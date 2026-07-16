import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getEmbedding, getEmbeddingConfig, getAvailableEmbeddingModels } from '../rag/embedding';
import * as sqlite from '../db/sqlite';

// Mock the sqlite module to avoid real DB calls
vi.mock('../db/sqlite', () => ({
  getSetting: vi.fn((key: string, defaultValue: string) => {
    const mockSettings: Record<string, string> = {
      embeddingProvider: 'openai-api',
      embeddingModel: 'text-embedding-3-small',
      openai_api_key: 'test-api-key-123',
      openai_api_url: 'https://api.openai.com/v1',
    };
    return mockSettings[key] ?? defaultValue;
  }),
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
});
