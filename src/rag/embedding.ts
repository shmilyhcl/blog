/**
 * Embedding module — calls various LLM providers' embedding APIs.
 * Compatible with OpenAI protocol (OpenAI, 百炼, OpenRouter, custom OpenAI).
 *
 * Batch ingestion goes through the provider's multi-input endpoint (one HTTP
 * request per ≤64 chunks instead of one per chunk), and identical chunk
 * contents are deduplicated through an on-disk cache (embedding_cache table)
 * so re-ingesting a document never re-bills the embedding API.
 *
 * DeepSeek is intentionally absent from EMBEDDING_PROVIDERS: their API does
 * not offer an embeddings endpoint.
 */
import { createHash } from 'crypto';
import { getCachedEmbedding, setCachedEmbedding, getSetting } from '../db/sqlite';
import { parseApiKeys, pickApiKeyOrder } from '../llm';

const EMBEDDING_PROVIDERS: Record<string, { defaultUrl: string; keySetting: string; urlSetting: string; defaultModel: string }> = {
  'openai-api':     { defaultUrl: 'https://api.openai.com/v1',               keySetting: 'openai_api_key',   urlSetting: 'openai_api_url',   defaultModel: 'text-embedding-3-small' },
  'openrouter-api': { defaultUrl: 'https://openrouter.ai/api/v1',            keySetting: 'openrouter_api_key', urlSetting: 'openrouter_api_url', defaultModel: 'openai/text-embedding-3-small' },
  'dashscope-api':  { defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keySetting: 'dashscope_api_key', urlSetting: 'DASHSCOPE_API_URL', defaultModel: 'text-embedding-v3' },
};

// Common embedding model output dimensions (informational only)
const MODEL_DIMENSIONS: Record<string, number> = {
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
  'text-embedding-ada-002': 1536,
  'text-embedding-v3': 1024,
};

export function getExpectedDimensions(model: string): number {
  return MODEL_DIMENSIONS[model] ?? 1536;
}

export interface EmbeddingConfig {
  provider: string;
  model: string;
  dimensions?: number;
}

export function getEmbeddingConfig(): EmbeddingConfig {
  const provider = getSetting('embeddingProvider', getSetting('selectedProvider', 'openai-api'));
  if (provider === 'deepseek-api') {
    throw new Error('DeepSeek 不提供 embeddings API，请在设置中改用 OpenAI / 阿里百炼 / OpenRouter 作为 embedding 供应商');
  }
  const model = getSetting('embeddingModel', '');
  const pConfig = EMBEDDING_PROVIDERS[provider];
  return {
    provider,
    model: model || (pConfig?.defaultModel ?? 'text-embedding-3-small'),
  };
}

function resolveEndpoint(cfg: EmbeddingConfig): { url: string; headers: Record<string, string> } {
  const pConfig = EMBEDDING_PROVIDERS[cfg.provider];
  if (!pConfig) {
    throw new Error(`Unknown embedding provider: ${cfg.provider}`);
  }

  const rawKey = getSetting(pConfig.keySetting, '') || process.env[pConfig.keySetting.toUpperCase()] || '';
  const keys = parseApiKeys(rawKey);
  const apiKey = pickApiKeyOrder(cfg.provider, keys)[0] || '';
  if (!apiKey) {
    throw new Error(`Missing API key for embedding provider: ${cfg.provider}`);
  }

  const baseUrl = getSetting(pConfig.urlSetting, '') || pConfig.defaultUrl;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
  };
  if (cfg.provider === 'openrouter-api') {
    headers['HTTP-Referer'] = 'http://localhost:3000';
    headers['X-Title'] = 'Dual Agent Orchestrator';
  }
  return { url: `${baseUrl.trim().replace(/\/$/, '')}/embeddings`, headers };
}

async function postEmbeddings(input: string[], cfg: EmbeddingConfig): Promise<number[][]> {
  const { url, headers } = resolveEndpoint(cfg);

  const body: Record<string, unknown> = {
    model: cfg.model,
    input,
  };
  if (cfg.dimensions) {
    body.dimensions = cfg.dimensions;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Embedding API error (${res.status}): ${errText}`);
  }

  const data = await res.json() as { data: Array<{ embedding: number[]; index?: number }> };
  if (!data.data?.length) {
    throw new Error('Empty embedding response');
  }

  // OpenAI-compatible APIs return vectors aligned with the input, either via
  // the `index` field or in order; handle both.
  const vectors: number[][] = new Array(input.length);
  data.data.forEach((item, j) => {
    const slot = typeof item.index === 'number' ? item.index : j;
    if (slot >= 0 && slot < input.length) vectors[slot] = item.embedding;
  });
  return vectors;
}

export async function getEmbedding(text: string, config?: EmbeddingConfig): Promise<number[]> {
  const cfg = config || getEmbeddingConfig();
  const [vector] = await postEmbeddings([text], cfg);
  if (!vector) {
    throw new Error('Empty embedding response');
  }
  return vector;
}

// ─── Embedding cache (dedup identical content across docs and re-ingestions) ─
// Storage lives in the canonical embedding_cache table (see db/sqlite.ts:
// textHash/provider/model/dimensions). The hash covers provider+model so a
// provider switch never serves stale vectors.

function cacheTextHash(cfg: EmbeddingConfig, text: string): string {
  return createHash('sha256').update(`${cfg.provider}:${cfg.model}:${text}`).digest('hex');
}

function lookupCachedEmbedding(cfg: EmbeddingConfig, text: string): number[] | null {
  try {
    const vector = getCachedEmbedding(cacheTextHash(cfg, text));
    return Array.isArray(vector) && vector.length > 0 ? vector : null;
  } catch {
    return null; // cache read failures are non-fatal
  }
}

function saveCachedEmbedding(cfg: EmbeddingConfig, text: string, vector: number[]): void {
  if (!vector?.length) return; // never cache empty/fake vectors
  try {
    setCachedEmbedding(cacheTextHash(cfg, text), vector, cfg.provider, cfg.model, vector.length);
  } catch { /* cache write failures are non-fatal */ }
}

/**
 * Batch embeddings for multiple texts. Sends one HTTP request per
 * EMBEDDING_BATCH_SIZE texts (the OpenAI multi-input endpoint), deduplicates
 * identical contents via the embedding cache, and falls back to per-text
 * requests if a batch request fails. Throws if any text cannot be embedded —
 * callers must never receive fabricated (e.g. zero) vectors.
 */
const EMBEDDING_BATCH_SIZE = 64;

export async function getEmbeddingsBatch(texts: string[], _concurrency?: number, config?: EmbeddingConfig): Promise<number[][]> {
  if (texts.length === 0) return [];

  const cfg = config || getEmbeddingConfig();
  resolveEndpoint(cfg); // fail fast on unknown provider / missing key

  // Dense initialization: a sparse `new Array(n)` would make the final .map()
  // skip holes and leave unfilled slots undefined.
  const results: (number[] | undefined)[] = Array(texts.length).fill(undefined);
  const pending: number[] = [];

  // 1. Serve whatever the cache already has
  for (let i = 0; i < texts.length; i++) {
    const cached = lookupCachedEmbedding(cfg, texts[i]);
    if (cached) results[i] = cached;
    else pending.push(i);
  }

  // 2. Embed the rest in batched requests
  for (let start = 0; start < pending.length; start += EMBEDDING_BATCH_SIZE) {
    const idxs = pending.slice(start, start + EMBEDDING_BATCH_SIZE);
    const batchTexts = idxs.map(i => texts[i]);

    let vectors: number[][] | null = null;
    try {
      vectors = await postEmbeddings(batchTexts, cfg);
    } catch (err: any) {
      console.warn(`[embedding] Batch request failed (${err.message?.slice(0, 120)}), falling back to per-text requests`);
    }

    if (vectors) {
      idxs.forEach((chunkIdx, j) => {
        const vector = vectors![j];
        if (vector?.length) {
          results[chunkIdx] = vector;
          saveCachedEmbedding(cfg, texts[chunkIdx], vector);
        }
      });
    }

    // Per-text retry for slots the batch left empty
    for (const chunkIdx of idxs) {
      if (results[chunkIdx]?.length) continue;
      try {
        const vector = await getEmbedding(texts[chunkIdx], cfg);
        results[chunkIdx] = vector;
        saveCachedEmbedding(cfg, texts[chunkIdx], vector);
      } catch (err: any) {
        console.warn(`[embedding] Failed for text[${chunkIdx}]:`, err.message?.slice(0, 120));
      }
    }
  }

  // 3. Fail loudly on any missing vector — no zero-vector fabrication
  const failedIdx = results.map((r, i) => (r?.length ? -1 : i)).filter(i => i >= 0);
  if (failedIdx.length > 0) {
    throw new Error(`Embedding failed for ${failedIdx.length}/${texts.length} texts (indices: ${failedIdx.slice(0, 10).join(', ')}${failedIdx.length > 10 ? '…' : ''})`);
  }
  return results as number[][];
}

// Re-export from shared utils for backward compatibility
export { cosineSimilarity } from './utils';

/**
 * Get available embedding models for the current provider.
 */
export function getAvailableEmbeddingModels(): Array<{ provider: string; model: string }> {
  return Object.entries(EMBEDDING_PROVIDERS).map(([key, val]) => ({
    provider: key,
    model: val.defaultModel,
  }));
}
