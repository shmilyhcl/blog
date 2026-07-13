/**
 * Embedding module — calls various LLM providers' embedding APIs.
 * Compatible with OpenAI protocol (百炼, DeepSeek, OpenRouter, custom OpenAI).
 */
import { getSetting } from '../db/sqlite';

const EMBEDDING_PROVIDERS: Record<string, { defaultUrl: string; keySetting: string; urlSetting: string; defaultModel: string }> = {
  'openai-api':     { defaultUrl: 'https://api.openai.com/v1',               keySetting: 'openai_api_key',   urlSetting: 'openai_api_url',   defaultModel: 'text-embedding-3-small' },
  'deepseek-api':   { defaultUrl: 'https://api.deepseek.com/v1',             keySetting: 'deepseek_api_key', urlSetting: 'deepseek_api_url', defaultModel: 'deepseek-embedding' },
  'openrouter-api': { defaultUrl: 'https://openrouter.ai/api/v1',            keySetting: 'openrouter_api_key', urlSetting: 'openrouter_api_url', defaultModel: 'openai/text-embedding-3-small' },
  'dashscope-api':  { defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keySetting: 'dashscope_api_key', urlSetting: 'dashscope_api_url', defaultModel: 'text-embedding-v3' },
};

export interface EmbeddingConfig {
  provider: string;
  model: string;
  dimensions?: number;
}

export function getEmbeddingConfig(): EmbeddingConfig {
  const provider = getSetting('embeddingProvider', getSetting('selectedProvider', 'openai-api'));
  const model = getSetting('embeddingModel', '');
  const pConfig = EMBEDDING_PROVIDERS[provider];
  return {
    provider,
    model: model || (pConfig?.defaultModel ?? 'text-embedding-3-small'),
  };
}

export async function getEmbedding(text: string, config?: EmbeddingConfig): Promise<number[]> {
  const cfg = config || getEmbeddingConfig();
  const pConfig = EMBEDDING_PROVIDERS[cfg.provider];

  if (!pConfig) {
    throw new Error(`Unknown embedding provider: ${cfg.provider}`);
  }

  const apiKey = getSetting(pConfig.keySetting, '') || process.env[pConfig.keySetting.toUpperCase()] || '';
  if (!apiKey) {
    throw new Error(`Missing API key for embedding provider: ${cfg.provider}`);
  }

  const baseUrl = getSetting(pConfig.urlSetting, '') || pConfig.defaultUrl;
  const fetchUrl = `${baseUrl.trim().replace(/\/$/, '')}/embeddings`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
  };
  if (cfg.provider === 'openrouter-api') {
    headers['HTTP-Referer'] = 'http://localhost:3000';
    headers['X-Title'] = 'Dual Agent Orchestrator';
  }

  const body: Record<string, unknown> = {
    model: cfg.model,
    input: [text],
  };
  if (cfg.dimensions) {
    body.dimensions = cfg.dimensions;
  }

  const res = await fetch(fetchUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Embedding API error (${res.status}): ${errText}`);
  }

  const data = await res.json() as { data: Array<{ embedding: number[] }> };
  const embedding = data.data?.[0]?.embedding;
  if (!embedding) {
    throw new Error('Empty embedding response');
  }

  return embedding;
}

/**
 * Batch embeddings for multiple texts with optional concurrency control.
 */
export async function getEmbeddingsBatch(texts: string[], concurrency = 5, config?: EmbeddingConfig): Promise<number[][]> {
  const results: number[][] = new Array(texts.length);
  let index = 0;

  async function worker() {
    while (index < texts.length) {
      const i = index++;
      try {
        results[i] = await getEmbedding(texts[i], config);
      } catch (err) {
        console.warn(`[embedding] Failed for text[${i}]:`, err);
        results[i] = new Array(1536).fill(0); // fallback zero vector
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, texts.length) }, worker));
  return results;
}

/**
 * Compute cosine similarity between two vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) throw new Error('Vector dimension mismatch');
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Get available embedding models for the current provider.
 */
export function getAvailableEmbeddingModels(): Array<{ provider: string; model: string }> {
  return Object.entries(EMBEDDING_PROVIDERS).map(([key, val]) => ({
    provider: key,
    model: val.defaultModel,
  }));
}
