import { GoogleGenAI, Type } from '@google/genai';
import { getSetting, setSetting } from './db/sqlite';
import { trackApiCall, trackTokens, trackCost, trackRoundDuration } from './agent/metrics';

export { Type };

export function getGenAi(): GoogleGenAI {
  const key = getSetting('google_api_key', '') || process.env.GEMINI_API_KEY || 'MOCK_KEY_IF_UNDEFINED';
  // API_BASE_URL is an OpenAI-protocol gateway override (agnes etc.). Feeding
  // it to the Google GenAI SDK builds /v1/v1beta/... URLs that 404 forever
  // (bug A family — provider/model/config must stay self-consistent), so only
  // reuse it when it clearly targets Google's API shape.
  const baseUrl = process.env.API_BASE_URL || '';
  const httpOptions: any = { headers: { 'User-Agent': 'aistudio-build' } };
  if (baseUrl && /generativelanguage\.googleapis\.com|\/v1beta/.test(baseUrl)) {
    httpOptions.baseUrl = baseUrl;
  }
  return new GoogleGenAI({ apiKey: key, httpOptions });
}

/**
 * Select the appropriate LLM model based on task type.
 * - coding: expensive model for code generation
 * - review/research: cheap model for analysis tasks
 */
export function selectModelForTask(taskType: 'coding' | 'review' | 'research'): string {
  const overrides: Record<string, string> = {
    coding: getSetting('codingModel', '') || '',
    review: getSetting('reviewModel', '') || '',
    research: getSetting('researchModel', '') || '',
  };
  if (overrides[taskType]) return overrides[taskType];
  // Provider-consistent default: review/research used to hardcode the agnes
  // model name, which broke the moment selectedProvider changed (bug A family
  // — a provider and its model name must switch together).
  return getSetting('selectedModel', 'agnes-2.0-flash');
}

const PROVIDER_CONFIG: Record<string, { defaultUrl: string; keySetting: string; urlSetting: string }> = {
  'openai-api':     { defaultUrl: 'https://api.openai.com/v1',               keySetting: 'openai_api_key',   urlSetting: 'openai_api_url' },
  'deepseek-api':   { defaultUrl: 'https://api.deepseek.com/v1',             keySetting: 'deepseek_api_key', urlSetting: 'deepseek_api_url' },
  'openrouter-api': { defaultUrl: 'https://openrouter.ai/api/v1',            keySetting: 'openrouter_api_key', urlSetting: 'openrouter_api_url' },
  'dashscope-api':  { defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keySetting: 'dashscope_api_key', urlSetting: 'dashscope_api_url' },
};

// Rough blended USD price per 1M tokens (input+output mixed) per provider,
// for the metrics dashboard only — not a billing source. Override per
// provider via the setting `costPer1MUsd_<provider>` (e.g. "2.5").
const BLENDED_COST_PER_1M_USD: Record<string, number> = {
  'google-gemini':  0.25,
  'openai-api':     2.5,
  'deepseek-api':   0.5,
  'openrouter-api': 1.5,
  'dashscope-api':  0.4,
};

/** Rough cost estimate in USD for `tokens` on `provider`. */
export function estimateCostUsd(provider: string, tokens: number): number {
  const override = Number(getSetting(`costPer1MUsd_${provider}`, ''));
  const rate = Number.isFinite(override) && override > 0
    ? override
    : (BLENDED_COST_PER_1M_USD[provider] ?? 1);
  return (tokens / 1_000_000) * rate;
}

/** Pull total token usage out of a Gemini or OpenAI-compatible response body. */
export function extractUsageTokens(body: unknown): number {
  if (!body || typeof body !== 'object') return 0;
  const anyBody = body as any;
  const gemini = anyBody.usageMetadata?.totalTokenCount;
  if (typeof gemini === 'number') return gemini;
  const openai = anyBody.usage?.total_tokens;
  if (typeof openai === 'number') return openai;
  return 0;
}

// ─── Provider failover (circuit breaker) ─────────────────────────────────
// Failures are counted per PROVIDER (not per run — runs are concurrent and
// their counts would clobber each other) with a cooldown, so a provider that
// stopped failing becomes eligible again without an explicit probe.

const llmFailureCount = new Map<string, number>();
const llmLastFailureAt = new Map<string, number>();
const MAX_LLM_FAILURES_BEFORE_FALLBACK = 3;
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

function isProviderConfigured(provider: string): boolean {
  if (provider === 'google-gemini') {
    return !!(getSetting('google_api_key', '') || process.env.GEMINI_API_KEY);
  }
  const meta = PROVIDER_CONFIG[provider];
  if (!meta) return false;
  return !!(getSetting(meta.keySetting, '') || process.env[`${meta.keySetting.toUpperCase()}`]);
}

/**
 * OpenAI-compatible providers (chat/completions) each carry their own settings
 * key + base URL, so switching among them is self-consistent. google-gemini
 * speaks the GenAI protocol and builds its endpoint from env (API_BASE_URL)
 * with its own model family — falling back to it from an OpenAI-compatible
 * provider produces mismatched URL/model requests that 404 and never recover
 * (runbook 2026-09-30 bug A), so it is never a fallback TARGET from that side.
 */
const OPENAI_COMPATIBLE_ORDER = ['openai-api', 'deepseek-api', 'openrouter-api', 'dashscope-api'];

/**
 * Next configured provider after the current one within a compatible protocol
 * family. Returns null when no viable fallback exists — callers then keep the
 * current provider (its failures surface honestly, e.g. 429, instead of
 * dead-switching to an unusable one).
 */
export function getFallbackProvider(): string | null {
  const current = getSetting('selectedProvider', 'google-gemini');
  if (current === 'google-gemini') {
    // GenAI → OpenAI-compatible is safe: each candidate has its own key/URL.
    return OPENAI_COMPATIBLE_ORDER.find(p => isProviderConfigured(p)) ?? null;
  }
  const idx = OPENAI_COMPATIBLE_ORDER.indexOf(current);
  if (idx === -1) return null; // unknown provider — nothing to fall back to
  for (let i = 1; i < OPENAI_COMPATIBLE_ORDER.length; i++) {
    const candidate = OPENAI_COMPATIBLE_ORDER[(idx + i) % OPENAI_COMPATIBLE_ORDER.length];
    if (isProviderConfigured(candidate)) return candidate;
  }
  return null; // no other configured OpenAI-compatible provider — stay put
}

/**
 * Record a provider failure and switch the global provider once the
 * consecutive-failure threshold is reached. Returns the provider switched to,
 * or null when no switch happened yet. Concurrent runs converge on the same
 * fallback because the switch only happens from the currently selected
 * provider (last-write-wins between different failing providers is avoided).
 */
export function handleLlmFailure(failedProvider: string): string | null {
  const now = Date.now();
  const lastAt = llmLastFailureAt.get(failedProvider) || 0;
  const count = now - lastAt > FAILURE_COOLDOWN_MS ? 1 : (llmFailureCount.get(failedProvider) || 0) + 1;
  llmFailureCount.set(failedProvider, count);
  llmLastFailureAt.set(failedProvider, now);
  // Keep the maps bounded — entries only exist per known provider name.
  if (count < MAX_LLM_FAILURES_BEFORE_FALLBACK) return null;

  llmFailureCount.set(failedProvider, 0);
  const current = getSetting('selectedProvider', 'google-gemini');
  if (current !== failedProvider) return null; // someone else already switched
  const fallback = getFallbackProvider();
  if (!fallback || fallback === failedProvider) {
    console.warn(`[LLM] Provider "${failedProvider}" failed ${MAX_LLM_FAILURES_BEFORE_FALLBACK}x — no compatible fallback configured, staying put`);
    return null;
  }
  setSetting('selectedProvider', fallback);
  console.warn(`[LLM] Provider "${failedProvider}" failed ${MAX_LLM_FAILURES_BEFORE_FALLBACK}x — switching to "${fallback}"`);
  return fallback;
}

export async function callUnifiedLlm(options: {
  systemInstruction?: string; prompt: string; schema: any; model: string;
  /** Invoked with the real token usage extracted from the provider response (0 if unavailable). */
  onUsage?: (tokens: number) => void;
}): Promise<string> {
  const provider = getSetting('selectedProvider', 'google-gemini');
  trackApiCall();
  const startedAt = Date.now();
  const record = (providerId: string, usageSource: unknown): void => {
    const tokens = extractUsageTokens(usageSource);
    if (tokens > 0) trackTokens(tokens);
    trackCost(estimateCostUsd(providerId, tokens));
    trackRoundDuration(Date.now() - startedAt);
    options.onUsage?.(tokens);
  };

  if (provider === 'google-gemini') {
    const ai = getGenAi();
    const config: any = { responseMimeType: 'application/json', responseSchema: options.schema };
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    const response = await ai.models.generateContent({
      model: options.model, contents: [{ text: options.prompt }], config,
    });
    record('google-gemini', response);
    return response.text || '{}';
  }

  const pConfig = PROVIDER_CONFIG[provider];
  if (!pConfig) {
    console.warn(`[LLM] Unknown provider "${provider}", falling back to Gemini`);
    const ai = getGenAi();
    const config: any = { responseMimeType: 'application/json', responseSchema: options.schema };
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    const response = await ai.models.generateContent({
      model: 'gemini-2.0-flash',
      contents: [{ text: `[System override fallback from ${provider} due to missing API Key]:\n${options.prompt}` }],
      config,
    });
    record('google-gemini', response);
    return response.text || '{}';
  }

  const apiKey = getSetting(pConfig.keySetting, '') || process.env[`${pConfig.keySetting.toUpperCase()}`] || '';
  const baseUrl = getSetting(pConfig.urlSetting, '') || pConfig.defaultUrl;

  if (!apiKey) {
    console.log(`[LLM] Missing API key for ${provider}, falling back to Gemini`);
    const ai = getGenAi();
    const config: any = { responseMimeType: 'application/json', responseSchema: options.schema };
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    const response = await ai.models.generateContent({
      model: 'gemini-2.0-flash',
      contents: [{ text: `[System override fallback from ${provider} due to missing API Key]:\n${options.prompt}` }],
      config,
    });
    record('google-gemini', response);
    return response.text || '{}';
  }

  const messages: any[] = [];
  if (options.systemInstruction) messages.push({ role: 'system', content: options.systemInstruction });
  messages.push({
    role: 'user',
    content: `${options.prompt}\n\nPlease output your response as valid JSON matching this schema:\n${JSON.stringify(options.schema, null, 2)}`,
  });

  const fetchUrl = `${baseUrl.trim().replace(/\/$/, '')}/chat/completions`;
  const maxRetries = 2;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`,
      };
      if (provider === 'openrouter-api') {
        headers['HTTP-Referer'] = 'http://localhost:3000';
        headers['X-Title'] = 'Dual Agent Orchestrator';
      }
      const res = await fetch(fetchUrl, {
        method: 'POST', headers,
        body: JSON.stringify({ model: options.model, messages, response_format: { type: 'json_object' }, temperature: 0.2 }),
        // A hung provider must not block the agent loop forever.
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status === 429 || res.status === 500 || res.status === 503) {
        // Retryable server errors and rate limits (429) with exponential backoff + jitter
        const errorBody = await res.text();
        lastError = new Error(`HTTP Error from ${provider} (${res.status}): ${errorBody}`);
        if (attempt < maxRetries) {
          const retryAfterSec = Number(res.headers.get('retry-after'));
          const delayMs = !isNaN(retryAfterSec) && retryAfterSec > 0
            ? Math.min(retryAfterSec * 1000, 15000)
            : 1000 * Math.pow(2, attempt) + Math.random() * 500;
          await new Promise(r => setTimeout(r, delayMs));
          continue;
        }
        throw lastError;
      }
      if (!res.ok) throw new Error(`HTTP Error from ${provider} (${res.status}): ${await res.text()}`);
      const data = await res.json() as any;
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error(`Empty completion content returned by ${provider}`);
      record(provider, data);
      return content;
    } catch (err: any) {
      // Non-retryable error (or retries exhausted) — rethrow immediately.
      // The old `lastError && attempt < maxRetries → continue` made the first
      // 500 retroactively retry every later error, without backoff.
      if (!(lastError && lastError === err && attempt < maxRetries)) throw err;
    }
  }
  throw lastError || new Error('callUnifiedLlm failed');
}

export function safeJsonParse(raw: string, fallback: Record<string, any>, context = ''): Record<string, any> {
  try { return JSON.parse(raw || '{}') as Record<string, any>; }
  catch (e: any) {
    console.warn(`[safeJsonParse] Failed to parse JSON${context ? ` (${context})` : ''}: ${raw.slice(0, 200)}`);
    return fallback;
  }
}

export function extractJsonFromLlm(raw: string | null | undefined, fallback: Record<string, any>, context = ''): Record<string, any> {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as Record<string, any>; } catch {}
  const codeBlockMatch = raw.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/);
  if (codeBlockMatch) { try { return JSON.parse(codeBlockMatch[1].trim()) as Record<string, any>; } catch {} }
  const jsonMatch = raw.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (jsonMatch) { try { return JSON.parse(jsonMatch[1]) as Record<string, any>; } catch {} }
  console.warn(`[extractJsonFromLlm] No valid JSON found${context ? ` (${context})` : ''}: ${raw.slice(0, 200)}`);
  return fallback;
}

/** Test-only: reset failover counters between test cases. */
export function __resetLlmFailureStateForTests(): void {
  llmFailureCount.clear();
  llmLastFailureAt.clear();
}

export { llmFailureCount, MAX_LLM_FAILURES_BEFORE_FALLBACK };
