import { describe, it, expect, vi, beforeEach } from 'vitest';
import { estimateCostUsd, extractUsageTokens, extractJsonFromLlm, handleLlmFailure, getFallbackProvider, selectModelForTask, parseApiKeys, pickApiKeyOrder, markKeyCooldown, __resetLlmFailureStateForTests } from './llm';
import { getSetting, setSetting } from './db/sqlite';

vi.mock('./db/sqlite', () => ({
  getSetting: vi.fn(() => ''),
  setSetting: vi.fn(),
}));

const mockGetSetting = vi.mocked(getSetting);
const mockSetSetting = vi.mocked(setSetting);

describe('extractUsageTokens', () => {
  it('reads Gemini usageMetadata', () => {
    expect(extractUsageTokens({ usageMetadata: { totalTokenCount: 123 } })).toBe(123);
  });

  it('reads OpenAI-compatible usage', () => {
    expect(extractUsageTokens({ usage: { total_tokens: 456 } })).toBe(456);
  });

  it('returns 0 for absent or malformed bodies', () => {
    expect(extractUsageTokens(null)).toBe(0);
    expect(extractUsageTokens('nope')).toBe(0);
    expect(extractUsageTokens({})).toBe(0);
    expect(extractUsageTokens({ usage: { total_tokens: 'many' } })).toBe(0);
  });
});

describe('estimateCostUsd', () => {
  it('uses the blended rate table for known providers', () => {
    expect(estimateCostUsd('openai-api', 1_000_000)).toBeCloseTo(2.5, 6);
    expect(estimateCostUsd('google-gemini', 2_000_000)).toBeCloseTo(0.5, 6);
  });

  it('falls back to a conservative default for unknown providers', () => {
    expect(estimateCostUsd('mystery-provider', 1_000_000)).toBeCloseTo(1, 6);
  });

  it('scales linearly with tokens', () => {
    expect(estimateCostUsd('deepseek-api', 100_000)).toBeCloseTo(0.05, 6);
  });
});

describe('extractJsonFromLlm', () => {
  it('parses a direct JSON response', () => {
    expect(extractJsonFromLlm('{"isSafe": true}', { isSafe: false })).toEqual({ isSafe: true });
  });

  it('extracts JSON from a ```json code block', () => {
    const raw = '分析结果如下：\n```json\n{"summary": "ok", "count": 2}\n```\n希望有帮助';
    expect(extractJsonFromLlm(raw, {})).toEqual({ summary: 'ok', count: 2 });
  });

  it('extracts an embedded JSON object from surrounding prose', () => {
    const raw = 'Here is my decision: {"isSafe": false, "reason": "rm -rf"} — please review.';
    expect(extractJsonFromLlm(raw, {})).toEqual({ isSafe: false, reason: 'rm -rf' });
  });

  it('extracts an embedded JSON array', () => {
    const raw = '可选方案: ["react", "vue"] 供参考';
    expect(extractJsonFromLlm(raw, { items: [] } as any)).toEqual(['react', 'vue']);
  });

  it('returns the fallback for non-JSON output', () => {
    const fallback = { summary: '' };
    expect(extractJsonFromLlm('抱歉，我无法完成该请求。', fallback)).toBe(fallback);
  });

  it('returns the fallback for null/undefined/empty input', () => {
    expect(extractJsonFromLlm(null, { a: 1 })).toEqual({ a: 1 });
    expect(extractJsonFromLlm(undefined, { a: 1 })).toEqual({ a: 1 });
    expect(extractJsonFromLlm('', { a: 1 })).toEqual({ a: 1 });
  });
});

describe('provider failover (handleLlmFailure / getFallbackProvider)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetLlmFailureStateForTests();
    mockGetSetting.mockImplementation(() => '');
    // No provider keys in the test environment.
    for (const k of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY', 'DASHSCOPE_API_KEY']) {
      delete process.env[k];
    }
  });

  it('does not switch before the failure threshold', () => {
    expect(handleLlmFailure('openai-api')).toBeNull();
    expect(handleLlmFailure('openai-api')).toBeNull();
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('switches to a configured fallback at the threshold', () => {
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedProvider') return 'openai-api';
      if (key === 'deepseek_api_key') return 'sk-test';
      return '';
    });
    handleLlmFailure('openai-api');
    handleLlmFailure('openai-api');
    const switched = handleLlmFailure('openai-api');
    expect(switched).toBe('deepseek-api');
    expect(mockSetSetting).toHaveBeenCalledWith('selectedProvider', 'deepseek-api');
  });

  it('getFallbackProvider skips unconfigured providers', () => {
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedProvider') return 'openai-api';
      if (key === 'dashscope_api_key') return 'sk-dash';
      return '';
    });
    // openai/deepseek/openrouter have no key configured — dashscope is first.
    expect(getFallbackProvider()).toBe('dashscope-api');
  });

  it('never returns the currently failing provider', () => {
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedProvider') return 'google-gemini';
      if (key === 'deepseek_api_key') return 'sk-test';
      return '';
    });
    const fallback = getFallbackProvider();
    expect(fallback).not.toBe('google-gemini');
    expect(fallback).toBe('deepseek-api');
  });

  it('returns null instead of google-gemini when no OpenAI-compatible fallback is configured (404-deadlock guard)', () => {
    // The production incident shape: GEMINI_API_KEY present in env but
    // API_BASE_URL points at an OpenAI gateway — gemini protocol can't run
    // there, so it must not be chosen as a fallback target.
    process.env.GEMINI_API_KEY = 'gemini-key';
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedProvider') return 'openai-api';
      if (key === 'openai_api_key') return 'sk-current';
      return '';
    });
    expect(getFallbackProvider()).toBeNull();
  });

  it('does not switch providers at the threshold when no viable fallback exists', () => {
    process.env.GEMINI_API_KEY = 'gemini-key';
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedProvider') return 'openai-api';
      if (key === 'openai_api_key') return 'sk-current';
      return '';
    });
    handleLlmFailure('openai-api');
    handleLlmFailure('openai-api');
    expect(handleLlmFailure('openai-api')).toBeNull();
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('returns null for google-gemini current provider when no OpenAI-compatible provider is configured', () => {
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedProvider') return 'google-gemini';
      if (key === 'google_api_key') return 'gemini-key';
      return '';
    });
    expect(getFallbackProvider()).toBeNull();
  });
});

describe('selectModelForTask', () => {
  it('returns selectedModel for review tasks — never a foreign provider model name', () => {
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'selectedModel') return 'gemini-2.0-flash';
      return '';
    });
    expect(selectModelForTask('review')).toBe('gemini-2.0-flash');
    expect(selectModelForTask('research')).toBe('gemini-2.0-flash');
    expect(selectModelForTask('coding')).toBe('gemini-2.0-flash');
  });

  it('per-task overrides win over selectedModel', () => {
    mockGetSetting.mockImplementation((key: string) => {
      if (key === 'reviewModel') return 'cheap-review-model';
      if (key === 'selectedModel') return 'main-model';
      return '';
    });
    expect(selectModelForTask('review')).toBe('cheap-review-model');
    expect(selectModelForTask('coding')).toBe('main-model');
  });

  it('falls back to the legacy agnes default when selectedModel is unset', () => {
    mockGetSetting.mockImplementation((_key: string, dflt?: string) => dflt ?? '');
    expect(selectModelForTask('review')).toBe('agnes-2.0-flash');
  });
});

describe('multi-API-key load balancing & 429 cooldown failover', () => {
  beforeEach(() => {
    __resetLlmFailureStateForTests();
  });

  it('parses newline, comma, and semicolon separated keys with deduplication', () => {
    expect(parseApiKeys('sk-1, sk-2\nsk-3; sk-2\n  ')).toEqual(['sk-1', 'sk-2', 'sk-3']);
    expect(parseApiKeys('')).toEqual([]);
  });

  it('round-robins across healthy keys for load balancing', () => {
    const keys = ['sk-a', 'sk-b', 'sk-c'];
    expect(pickApiKeyOrder('openai-api', keys)[0]).toBe('sk-a');
    expect(pickApiKeyOrder('openai-api', keys)[0]).toBe('sk-b');
    expect(pickApiKeyOrder('openai-api', keys)[0]).toBe('sk-c');
    expect(pickApiKeyOrder('openai-api', keys)[0]).toBe('sk-a');
  });

  it('skips rate-limited (429) keys and routes immediately to healthy keys', () => {
    const keys = ['sk-1', 'sk-2', 'sk-3'];
    const now = 1_000_000;
    markKeyCooldown('openai-api', 'sk-1', 60_000, now);
    const order = pickApiKeyOrder('openai-api', keys, now + 1000);
    expect(order).not.toContain('sk-1');
    expect(order).toEqual(['sk-2', 'sk-3']);

    // Once cooldown expires, sk-1 becomes eligible again
    const afterExpiry = pickApiKeyOrder('openai-api', keys, now + 61_000);
    expect(afterExpiry).toContain('sk-1');
  });
});
