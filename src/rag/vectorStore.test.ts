import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

// Regression test for the P0 fix: on a FRESH database the vector tables were
// never created (initVectorStore had no caller), so storeChunk silently lost
// embeddings and searchSimilar crashed. The lazy ensureVectorTables() path
// must make both work on a brand-new DB, sqlite-vec or not.

let vectorStore: typeof import('./vectorStore');
let tmpDir: string;
let sqlite: any;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-store-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.db');
  vi.resetModules();
  // Embedding config provider — keep it deterministic and offline.
  vi.mock('./embedding', () => ({
    getEmbeddingConfig: () => ({ provider: 'openai-api', model: 'text-embedding-3-small' }),
  }));
  sqlite = await import('../db/sqlite');
  sqlite.initDb();
  vectorStore = await import('./vectorStore');
});

// doc_chunks.docId has an FK to knowledge_docs — seed parent rows per test.
function seedDoc(id: string): void {
  sqlite.db.prepare(`
    INSERT OR IGNORE INTO knowledge_docs (id, title, category, path, source, status, content, createdAt, updatedAt)
    VALUES (?, ?, '', '', 'test', 'active', '', ?, ?)
  `).run(id, id, new Date().toISOString(), new Date().toISOString());
}

beforeEach(() => {
  // Tables are created lazily on the first storeChunk/searchSimilar call —
  // only clean up those that exist yet.
  for (const t of ['vec_embeddings', 'doc_chunks', 'knowledge_docs']) {
    const exists = sqlite.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
    if (exists) sqlite.db.exec(`DELETE FROM ${t};`);
  }
});

afterAll(() => {
  try { sqlite?.db?.close?.(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
  vi.resetModules();
});

describe('vectorStore lazy initialization', () => {
  it('storeChunk + searchSimilar work on a fresh database without explicit init', () => {
    seedDoc('d1');
    const embedding = Array.from({ length: 8 }, (_, i) => i / 8);
    vectorStore.storeChunk(
      { id: 'c1', docId: 'd1', chunkIndex: 0, content: 'hello world', metadata: {} as any, createdAt: new Date().toISOString() },
      embedding
    );

    const results = vectorStore.searchSimilar(embedding, 5);
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].chunkId).toBe('c1');
    expect(results[0].score).toBeCloseTo(1, 5);
  });

  it('deleteChunksForDoc removes both chunk and embedding', () => {
    seedDoc('d2');
    const embedding = [1, 0, 0, 0, 0, 0, 0, 0];
    vectorStore.storeChunk(
      { id: 'c2', docId: 'd2', chunkIndex: 0, content: 'to be deleted', metadata: {} as any, createdAt: new Date().toISOString() },
      embedding
    );
    vectorStore.deleteChunksForDoc('d2');

    const results = vectorStore.searchSimilar(embedding, 10);
    expect(results.find(r => r.chunkId === 'c2')).toBeUndefined();
  });
});
