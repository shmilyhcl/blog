import { describe, it, expect, vi } from 'vitest';
import { estimateCostUsd, extractUsageTokens, extractJsonFromLlm } from './llm';

vi.mock('./db/sqlite', () => ({
  getSetting: vi.fn(() => ''),
}));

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
