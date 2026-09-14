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
import { db, getSetting } from '../db/sqlite';

const EMBEDDING_PROVIDERS: Record<string, { defaultUrl: string; keySetting: string; urlSetting: string; defaultModel: string }> = {
  'openai-api':     { defaultUrl: 'https://api.openai.com/v1',               keySetting: 'openai_api_key',   urlSetting: 'openai_api_url',   defaultModel: 'text-embedding-3-small' },
  'openrouter-api': { defaultUrl: 'https://openrouter.ai/api/v1',            keySetting: 'openrouter_api_key', urlSetting: 'openrouter_api_url', defaultModel: 'openai/text-embedding-3-small' },
  'dashscope-api':  { defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keySetting: 'dashscope_api_key', urlSetting: 'DASHSCOPE_API_URL', defaultModel: 'text-embedding-v3' },
};

// Common embedding model output dimensions (for zero-vector fallbacks)
const MODEL_DIMENSIONS: Record<string, number> = {
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
  'text-embedding-ada-002': 1536,
  'text-embedding-v3': 1024,
};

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

  const apiKey = getSetting(pConfig.keySetting, '') || process.env[pConfig.keySetting.toUpperCase()] || '';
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

let cacheState: 'init' | 'ok' | 'off' = 'init';

function ensureEmbeddingCache(): void {
  if (cacheState !== 'init' || !db) return;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS embedding_cache (
        key TEXT PRIMARY KEY,
        dimension INTEGER NOT NULL,
        embedding TEXT NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
    cacheState = 'ok';
  } catch (err: any) {
    console.warn('[embedding] cache table unavailable, dedup disabled:', err.message);
    cacheState = 'off';
  }
}

function cacheKey(cfg: EmbeddingConfig, text: string): string {
  const hash = createHash('sha1').update(text).digest('hex');
  return `${cfg.provider}:${cfg.model}:${hash}`;
}

function getCachedEmbedding(key: string): number[] | null {
  if (cacheState !== 'ok' || !db) return null;
  try {
    const row = db.prepare('SELECT embedding FROM embedding_cache WHERE key = ?').get(key) as { embedding: string } | undefined;
    if (!row) return null;
    const vector = JSON.parse(row.embedding) as number[];
    return Array.isArray(vector) && vector.length > 0 ? vector : null;
  } catch {
    return null;
  }
}

function putCachedEmbedding(key: string, vector: number[]): void {
  if (cacheState !== 'ok' || !db || vector.length === 0) return;
  try {
    db.prepare('INSERT OR REPLACE INTO embedding_cache (key, dimension, embedding, createdAt) VALUES (?, ?, ?, ?)')
      .run(key, vector.length, JSON.stringify(vector), new Date().toISOString());
  } catch { /* cache write failures are non-fatal */ }
}

/**
 * Batch embeddings for multiple texts. Sends one HTTP request per
 * EMBEDDING_BATCH_SIZE texts (the OpenAI multi-input endpoint), deduplicates
 * identical contents via the embedding cache, and falls back to per-text
 * requests if a batch request fails. Unrecoverable failures produce zero
 * vectors so ingestion can continue.
 */
const EMBEDDING_BATCH_SIZE = 64;

export async function getEmbeddingsBatch(texts: string[], _concurrency?: number, config?: EmbeddingConfig): Promise<number[][]> {
  if (texts.length === 0) return [];

  const cfg = config || getEmbeddingConfig();
  resolveEndpoint(cfg); // fail fast on unknown provider / missing key

  ensureEmbeddingCache();

  // Dense initialization: a sparse `new Array(n)` would make the final .map()
  // skip holes and leave unfilled slots undefined.
  const results: (number[] | undefined)[] = Array(texts.length).fill(undefined);
  const pending: number[] = [];

  // 1. Serve whatever the cache already has
  for (let i = 0; i < texts.length; i++) {
    const cached = getCachedEmbedding(cacheKey(cfg, texts[i]));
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
          putCachedEmbedding(cacheKey(cfg, texts[chunkIdx]), vector);
        }
      });
    }

    // Per-text retry for slots the batch left empty
    for (const chunkIdx of idxs) {
      if (results[chunkIdx]?.length) continue;
      try {
        const vector = await getEmbedding(texts[chunkIdx], cfg);
        results[chunkIdx] = vector;
        putCachedEmbedding(cacheKey(cfg, texts[chunkIdx]), vector);
      } catch (err: any) {
        console.warn(`[embedding] Failed for text[${chunkIdx}]:`, err.message?.slice(0, 120));
      }
    }
  }

  // 3. Zero-vector fallback so ingestion can continue
  const fallbackDim = MODEL_DIMENSIONS[cfg.model] ?? 1536;
  return results.map(r => (r?.length ? r : new Array(fallbackDim).fill(0)));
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
