/**
 * Unified LLM Provider Adapter.
 *
 * Provides a single `callLlm()` entry point that routes to any configured
 * AI provider (Google Gemini, OpenAI, DeepSeek, OpenRouter, DashScope)
 * using their OpenAI-compatible `/chat/completions` endpoint, or the native
 * Gemini SDK for Google.
 *
 * Design principles:
 * - Provider-agnostic: callers never import provider-specific code
 * - Structured output: optional JSON Schema enforcement via response_format
 * - Fallback chain: if a provider fails after retries, falls back to Gemini
 * - Metrics tracking: logs token usage per call
 */

import { LlmRequest, LlmResponse, ProviderConfig } from '../types/index.js';

// ─── Provider Registry ────────────────────────────────────────────────────

const PROVIDERS: Record<string, ProviderConfig> = {
  'google-gemini': {
    name: 'Google Gemini',
    keyEnv: 'GOOGLE_API_KEY',
    urlSetting: '',
    defaultUrl: '',
  },
  'openai-api': {
    name: 'OpenAI',
    keyEnv: 'OPENAI_API_KEY',
    urlSetting: 'OPENAI_API_URL',
    defaultUrl: 'https://api.openai.com/v1',
  },
  'deepseek-api': {
    name: 'DeepSeek',
    keyEnv: 'DEEPSEEK_API_KEY',
    urlSetting: 'DEEPSEEK_API_URL',
    defaultUrl: 'https://api.deepseek.com/v1',
  },
  'openrouter-api': {
    name: 'OpenRouter',
    keyEnv: 'OPENROUTER_API_KEY',
    urlSetting: 'OPENROUTER_API_URL',
    defaultUrl: 'https://openrouter.ai/api/v1',
  },
  'dashscope-api': {
    name: 'DashScope (通义千问)',
    keyEnv: 'DASHSCOPE_API_KEY',
    urlSetting: 'DASHSCOPE_API_URL',
    defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
};

const FALLBACK_ORDER = ['openai-api', 'deepseek-api', 'openrouter-api', 'dashscope-api', 'google-gemini'];

// ─── Config Resolution ────────────────────────────────────────────────────

function getSelectedProvider(): string {
  return process.env.SELECTED_PROVIDER || 'google-gemini';
}

function getSelectedModel(): string {
  return process.env.SELECTED_MODEL || 'gpt-4o-mini';
}

function getApiKey(providerKey: string): string {
  return process.env[providerKey] || '';
}

function getBaseUrl(config: ProviderConfig): string {
  const envUrl = config.urlSetting ? process.env[config.urlSetting] : null;
  return (envUrl || config.defaultUrl).replace(/\/$/, '');
}

// ─── Core Call ─────────────────────────────────────────────────────────────

const failureCount = new Map<string, number>();
const MAX_FAILURES_BEFORE_FALLBACK = 3;

export async function callLlm(req: LlmRequest): Promise<LlmResponse> {
  const provider = getSelectedProvider();
  return callWithProvider(provider, req, 0);
}

async function callWithProvider(
  provider: string,
  req: LlmRequest,
  depth: number
): Promise<LlmResponse> {
  if (depth > FALLBACK_ORDER.length) {
    throw new Error('All LLM providers failed');
  }

  const config = PROVIDERS[provider];
  if (!config) {
    console.warn(`[LLM] Unknown provider "${provider}", trying next fallback`);
    return callWithProvider(FALLBACK_ORDER[depth] ?? 'google-gemini', req, depth + 1);
  }

  try {
    if (provider === 'google-gemini') {
      return callGemini(req);
    }
    return callOpenAICompatible(provider, config, req);
  } catch (err: any) {
    const fails = (failureCount.get(provider) || 0) + 1;
    failureCount.set(provider, fails);
    console.error(`[LLM] ${provider} failed (${fails}/${MAX_FAILURES_BEFORE_FALLBACK}):`, err.message);

    if (fails >= MAX_FAILURES_BEFORE_FALLBACK) {
      // Reset counter and try next provider
      failureCount.set(provider, 0);
      const next = FALLBACK_ORDER[(FALLBACK_ORDER.indexOf(provider) + 1) % FALLBACK_ORDER.length];
      console.log(`[LLM] Switching to fallback provider: ${next}`);
      return callWithProvider(next, req, depth + 1);
    }
    throw err;
  }
}

// ─── Google Gemini (native SDK) ───────────────────────────────────────────

async function callGemini(req: LlmRequest): Promise<LlmResponse> {
  const apiKey = getApiKey('GOOGLE_API_KEY');
  if (!apiKey) throw new Error('GOOGLE_API_KEY not configured');

  let GoogleGenerativeAI: any;
  try {
    const mod = await import('@google/generative-ai');
    GoogleGenerativeAI = mod.GoogleGenerativeAI;
  } catch {
    throw new Error('@google/generative-ai not installed in assets/');
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: req.model || 'gemini-2.0-flash' });

  const config: any = {};
  if (req.schema) config.responseMimeType = 'application/json';

  const result = await model.generateContent({
    contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
    ...config,
  });

  const text = result.response?.text() || '';
  return { text, model: req.model, provider: 'google-gemini' };
}

// ─── OpenAI-Compatible (DeepSeek, OpenRouter, DashScope, generic OpenAI) ──

async function callOpenAICompatible(
  provider: string,
  config: ProviderConfig,
  req: LlmRequest
): Promise<LlmResponse> {
  const apiKey = getApiKey(config.keyEnv);
  if (!apiKey) throw new Error(`${config.keyEnv} not configured`);

  const baseUrl = getBaseUrl(config);
  const url = `${baseUrl}/chat/completions`;

  const messages: Array<{ role: string; content: string }> = [];
  if (req.systemInstruction) {
    messages.push({ role: 'system', content: req.systemInstruction });
  }
  messages.push({ role: 'user', content: req.prompt });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
  };

  // OpenRouter-specific headers
  if (provider === 'openrouter-api') {
    headers['HTTP-Referer'] = 'http://localhost:3001';
    headers['X-Title'] = 'Assets Backend';
  }

  const body: any = {
    model: req.model || getSelectedModel(),
    messages,
    temperature: 0.2,
  };

  if (req.schema) {
    body.response_format = { type: 'json_object' };
    // Append schema hint to prompt for providers that don't support json_object + schema
    messages[messages.length - 1].content +=
      `\n\nOutput must be valid JSON matching this schema:\n${JSON.stringify(req.schema)}`;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} from ${provider}: ${text.slice(0, 300)}`);
  }

  const data = await res.json() as any;
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error(`Empty response from ${provider}`);

  const usage = data.usage
    ? { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens }
    : undefined;

  return { text: content, model: req.model, provider, usage };
}

// ─── Utility: extract JSON from LLM response (handles markdown fences) ────

export function extractJson(text: string): Record<string, any> | null {
  // Try direct parse
  try { return JSON.parse(text); } catch {}

  // Try code fence
  const codeMatch = text.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/);
  if (codeMatch) {
    try { return JSON.parse(codeMatch[1].trim()); } catch {}
  }

  // Try first JSON-like object
  const jsonMatch = text.match(/(\{[\s\S]*\})/);
  if (jsonMatch) {
    try { return JSON.parse(jsonMatch[1]); } catch {}
  }

  return null;
}

// ─── Provider introspection ───────────────────────────────────────────────

export function listProviders(): { key: string; name: string; configured: boolean }[] {
  return Object.entries(PROVIDERS).map(([key, cfg]) => ({
    key,
    name: cfg.name,
    configured: !!getApiKey(cfg.keyEnv),
  }));
}

export { PROVIDERS, FALLBACK_ORDER };
