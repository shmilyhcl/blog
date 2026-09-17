import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  doc: null as any,
  executed: [] as string[],
  embeddingsMock: vi.fn(),
  storeChunkMock: vi.fn(),
}));

vi.mock('../db/sqlite', () => ({
  db: {
    prepare: (sql: string) => ({
      get: () => (sql.includes('SELECT * FROM knowledge_docs') ? state.doc : undefined),
      run: () => { state.executed.push(sql.trim().replace(/\s+/g, ' ')); return { changes: 1 }; },
    }),
    transaction: (fn: () => any) => () => fn(),
  },
  createKnowledgeDoc: vi.fn(), getKnowledgeDocByPath: vi.fn(), updateKnowledgeDoc: vi.fn(),
  getSetting: (_key: string, fallback: unknown) => fallback,
}));
vi.mock('../rag/embedding', () => ({ getEmbeddingsBatch: (...args: unknown[]) => state.embeddingsMock(...args) }));
vi.mock('../rag/vectorStore', () => ({ storeChunk: (...args: unknown[]) => state.storeChunkMock(...args) }));

import { ingestDocument } from './collector';

const doc = {
  id: 'doc-1', title: 'T', path: 'docs/t.md', category: null,
  content: Array.from({ length: 40 }, (_, i) => `Paragraph ${i} with enough words to split into chunks nicely.`).join('\n\n'),
  tags: '[]', source: 'manual',
};

beforeEach(() => {
  state.doc = { ...doc };
  state.executed = [];
  state.embeddingsMock.mockReset();
  state.storeChunkMock.mockReset();
  state.storeChunkMock.mockImplementation(() => {});
});

describe('ingestDocument — atomic reindex', () => {
  it('preserves the old index when embedding fails (nothing is deleted)', async () => {
    state.embeddingsMock.mockRejectedValue(new Error('embedding API down'));
    const res = await ingestDocument('doc-1');
    expect(res.chunks).toBe(0);
    expect(res.error).toContain('old index preserved');
    expect(state.executed.filter(sql => sql.startsWith('DELETE'))).toHaveLength(0);
    expect(state.executed.filter(sql => sql.startsWith('UPDATE'))).toHaveLength(0);
  });

  it('replaces the index atomically on success', async () => {
    state.embeddingsMock.mockImplementation(async (texts: string[]) => texts.map(t => [t.length, 1, 2]));
    const res = await ingestDocument('doc-1');
    expect(res.error).toBeUndefined();
    expect(res.chunks).toBeGreaterThan(0);
    expect(state.executed.filter(sql => sql.startsWith('DELETE FROM doc_chunks'))).toHaveLength(1);
    expect(state.executed.filter(sql => sql.startsWith('DELETE FROM vec_embeddings'))).toHaveLength(1);
    expect(state.storeChunkMock).toHaveBeenCalledTimes(res.chunks);
    expect(state.executed.filter(sql => sql.startsWith('UPDATE knowledge_docs'))).toHaveLength(1);
  });

  it('falls back to JSON vec_embeddings when the vector store rejects a chunk', async () => {
    state.embeddingsMock.mockImplementation(async (texts: string[]) => texts.map(t => [1, 2, 3]));
    state.storeChunkMock.mockImplementation(() => { throw new Error('vec table busy'); });
    const res = await ingestDocument('doc-1');
    expect(res.chunks).toBeGreaterThan(0);
    expect(state.executed.filter(sql => sql.includes('INSERT OR REPLACE INTO vec_embeddings'))).toHaveLength(res.chunks);
  });

  it('reports an error for a missing document without embedding anything', async () => {
    state.doc = null;
    const res = await ingestDocument('doc-1');
    expect(res.chunks).toBe(0);
    expect(res.error).toBe('Document not found');
    expect(state.embeddingsMock).not.toHaveBeenCalled();
  });
});
