import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getEmbedding, getEmbeddingsBatch, getEmbeddingConfig, getAvailableEmbeddingModels } from '../rag/embedding';

// Mock the sqlite module to avoid real DB calls. The embedding cache is a
// plain Map so dedup behavior is observable without a database.
const { mockGetSetting, mockSettings, cacheStore } = vi.hoisted(() => {
  const settings: Record<string, string> = {
    embeddingProvider: 'openai-api',
    embeddingModel: 'text-embedding-3-small',
    openai_api_key: 'test-api-key-123',
    openai_api_url: 'https://api.openai.com/v1',
  };
  return {
    mockSettings: settings,
    mockGetSetting: vi.fn((key: string, defaultValue?: string) => settings[key] ?? defaultValue),
    cacheStore: new Map<string, number[]>(),
  };
});

vi.mock('../db/sqlite', () => ({
  db: undefined,
  getSetting: (...args: unknown[]) => mockGetSetting(...(args as [string, string?])),
  getCachedEmbedding: (textHash: string) => cacheStore.get(textHash) ?? null,
  setCachedEmbedding: (textHash: string, embedding: number[]) => { cacheStore.set(textHash, embedding); },
}));

describe('getEmbeddingConfig', () => {
  it('returns valid config with defaults', () => {
    const config = getEmbeddingConfig();
    expect(config.provider).toBe('openai-api');
    expect(config.model).toBe('text-embedding-3-small');
  });
});

describe('getAvailableEmbeddingModels', () => {
  it('returns models for all providers', () => {
    const models = getAvailableEmbeddingModels();
    expect(models.length).toBeGreaterThanOrEqual(3);
    expect(models.some(m => m.provider === 'openai-api')).toBe(true);
    expect(models.some(m => m.provider === 'dashscope-api')).toBe(true);
  });
});

describe('getEmbedding', () => {
  const mockEmbedding = [0.1, 0.2, 0.3, 0.4, 0.5];

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockGetSetting.mockImplementation((key: string, defaultValue?: string) => mockSettings[key] ?? defaultValue);
  });

  it('calls the embedding API and returns vectors', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{ embedding: mockEmbedding }],
      }),
    } as Response);

    const result = await getEmbedding('hello world');
    expect(result).toEqual(mockEmbedding);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/embeddings'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Authorization': 'Bearer test-api-key-123',
        }),
      }),
    );
  });

  it('throws on API error', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => 'Invalid API key',
    } as Response);

    await expect(getEmbedding('test')).rejects.toThrow('Embedding API error');
  });

  it('throws on empty embedding response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [] }),
    } as Response);

    await expect(getEmbedding('test')).rejects.toThrow('Empty embedding response');
  });

  it('rejects deepseek as embedding provider (no embeddings API)', async () => {
    mockGetSetting.mockImplementation((key: string) => (key === 'embeddingProvider' ? 'deepseek-api' : ''));
    await expect(getEmbedding('x')).rejects.toThrow(/DeepSeek/);
    await expect(getEmbeddingsBatch(['x'])).rejects.toThrow(/DeepSeek/);
  });
});

describe('getEmbeddingsBatch', () => {
  beforeEach(() => {
    cacheStore.clear();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('embeds all texts in a single batched request', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          { index: 0, embedding: [1, 2, 3] },
          { index: 1, embedding: [4, 5, 6] },
        ],
      }),
    } as Response);

    const results = await getEmbeddingsBatch(['first text', 'second text']);
    expect(results).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.input).toEqual(['first text', 'second text']);
  });

  it('throws when a chunk cannot be embedded — no zero-vector fabrication', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ index: 0, embedding: [7, 8, 9] }], // slot 1 missing
        }),
      } as Response)
      .mockRejectedValueOnce(new Error('per-text retry failed'));

    await expect(getEmbeddingsBatch(['good', 'bad'])).rejects.toThrow(/Embedding failed for 1\/2 texts/);
  });

  it('falls back to per-text requests when the batch request fails', async () => {
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error('batch endpoint down'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ embedding: [1, 1] }] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ embedding: [2, 2] }] }),
      } as Response);

    const results = await getEmbeddingsBatch(['a', 'b']);
    expect(results).toEqual([[1, 1], [2, 2]]);
  });

  it('serves repeated texts from the cache without hitting the API again', async () => {
    cacheStore.clear();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [{ embedding: [9, 9, 9] }] }),
    } as Response);

    const first = await getEmbeddingsBatch(['repeat me']);
    expect(first).toEqual([[9, 9, 9]]);
    expect(fetch).toHaveBeenCalledTimes(1);

    // Second call with identical text is served entirely from cache
    const second = await getEmbeddingsBatch(['repeat me']);
    expect(second).toEqual([[9, 9, 9]]);
    expect(fetch).toHaveBeenCalledTimes(1); // unchanged
  });

  it('sends multiple batched requests when over the batch size cap', async () => {
    const texts = Array.from({ length: 70 }, (_, i) => `text-${i}`);
    // Two responses: 64 vectors, then 6 vectors
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: Array.from({ length: 64 }, (_, i) => ({ index: i, embedding: [i] })) }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: Array.from({ length: 6 }, (_, i) => ({ index: i, embedding: [64 + i] })) }),
      } as Response);

    const results = await getEmbeddingsBatch(texts);
    expect(results).toHaveLength(70);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(results[0]).toEqual([0]);
    expect(results[69]).toEqual([69]);
  });
});
