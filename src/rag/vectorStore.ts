/**
 * Vector store powered by sqlite-vec extension.
 * Handles embedding storage and KNN (k-nearest-neighbor) retrieval.
 */
import Database from 'better-sqlite3';
import { createRequire } from 'module';
import path from 'path';
import { db, getSetting } from '../db/sqlite';
import { DocChunk, ChunkMetadata } from '../types';
import { cosineSimilarity } from './utils';
import { getEmbeddingConfig } from './embedding';

// sqlite-vec ships a native extension — load it through a CJS require so both
// the ESM dev path (tsx/vitest) and the bundled CJS server can resolve it.
// esbuild's CJS output replaces `import.meta` with an empty object, so fall
// back to resolving from the working directory in that case.
let requireCjs: NodeRequire;
try {
  requireCjs = createRequire(import.meta.url);
} catch {
  requireCjs = createRequire(path.join(process.cwd(), '/'));
}

export interface VectorSearchResult {
  chunkId: string;
  docId: string;
  score: number;
  distance: number;
}

export interface VectorStats {
  totalChunks: number;
  totalDocs: number;
  vectorDimension: number;
}

/**
 * Detect the vector dimension from existing data or config.
 * Priority: existing vec_chunks schema > existing vec_embeddings > embedding config > default 1536.
 */
export function getVectorDimension(): number {
  if (!db) return 1536;

  // 1. Check existing vec_chunks schema for dimension
  try {
    const tableInfo = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='vec_chunks'"
    ).get() as { sql: string } | undefined;
    if (tableInfo?.sql) {
      const dimMatch = tableInfo.sql.match(/float\[(\d+)\]/);
      if (dimMatch) return parseInt(dimMatch[1], 10);
    }
  } catch {}

  // 2. Check existing vec_embeddings for actual dimension
  try {
    const row = db.prepare('SELECT embedding FROM vec_embeddings LIMIT 1').get() as { embedding: string } | undefined;
    if (row?.embedding) {
      const arr = JSON.parse(row.embedding) as number[];
      if (Array.isArray(arr) && arr.length > 0) return arr.length;
    }
  } catch {}

  // 3. Use embedding config
  try {
    const config = getEmbeddingConfig();
    // Common model dimensions
    const dimMap: Record<string, number> = {
      'text-embedding-3-small': 1536,
      'text-embedding-3-large': 3072,
      'text-embedding-ada-002': 1536,
      'text-embedding-v3': 1024,
    };
    if (dimMap[config.model]) return dimMap[config.model];
  } catch {}

  return 1536; // safe default
}

/**
 * Initialize the vector store tables.
 * Attempts to load the sqlite-vec extension; falls back to a JSON column
 * table when the extension is unavailable. Safe to call multiple times.
 */
export function initVectorStore() {
  if (!db) {
    throw new Error('Database not initialized');
  }

  // Try to load the sqlite-vec extension so the vec0 virtual table can be
  // created below. Failure is non-fatal — the JSON fallback covers it.
  try {
    const sqliteVec = requireCjs('sqlite-vec');
    if (typeof sqliteVec.load === 'function') {
      sqliteVec.load(db);
    }
  } catch (err: any) {
    console.warn('[vectorStore] sqlite-vec extension not available, using JSON fallback:', err.message);
  }

  const dim = getVectorDimension();

  // Create the vec0 virtual table for embeddings.
  // NOTE: no `distance_metric` table option — sqlite-vec 0.1.9 rejects it as
  // unknown, which used to push every database onto the JSON fallback. vec0's
  // default metric (L2) is used; searchSimilar maps distance → bounded score.
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
        embedding float[${dim}],
        chunk_id text,
        doc_id text
      )
    `);
  } catch (err: any) {
    // If sqlite-vec is not loaded, create a fallback table
    console.warn('[vectorStore] sqlite-vec not available, using fallback storage:', err.message);
  }

  // Ensure doc_chunks table exists
  db.exec(`
    CREATE TABLE IF NOT EXISTS doc_chunks (
      id TEXT PRIMARY KEY,
      docId TEXT NOT NULL,
      chunkIndex INTEGER NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      createdAt TEXT NOT NULL
    )
  `);

  // JSON fallback table — created unconditionally so writes/reads never hit a
  // missing table even if the vec0 virtual table creation above failed.
  db.exec(`
    CREATE TABLE IF NOT EXISTS vec_embeddings (
      chunk_id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      embedding TEXT NOT NULL  -- JSON array
    )
  `);

  // Index for faster lookups
  db.exec(`CREATE INDEX IF NOT EXISTS idx_doc_chunks_docId ON doc_chunks(docId)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_doc_chunks_index ON doc_chunks(docId, chunkIndex)`);
}

let vectorTablesReady = false;

/**
 * Lazily ensure the vector tables exist before any read/write. This is the
 * safety net for entry points that never call initVectorStore() explicitly
 * (tests, alternate boot paths). No-op after the first successful run.
 */
function ensureVectorTables(): void {
  if (vectorTablesReady || !db) return;
  try {
    initVectorStore();
    vectorTablesReady = true;
  } catch (err: any) {
    console.warn('[vectorStore] ensureVectorTables failed:', err.message);
  }
}

/**
 * Store a chunk with its embedding vector.
 */
export function storeChunk(chunk: DocChunk, embedding: number[]): void {
  if (!db) throw new Error('Database not initialized');
  ensureVectorTables();

  const metadata = typeof chunk.metadata === 'string' ? chunk.metadata : JSON.stringify(chunk.metadata);

  // Store chunk content
  db.prepare(`
    INSERT OR REPLACE INTO doc_chunks (id, docId, chunkIndex, content, metadata, createdAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(chunk.id, chunk.docId, chunk.chunkIndex, chunk.content, metadata, chunk.createdAt || new Date().toISOString());

  // Store embedding
  try {
    const vecTable = getVecTableName();
    if (vecTable === 'vec_chunks') {
      // sqlite-vec virtual table
      const serialized = serializeVector(embedding);
      db.prepare(`INSERT OR REPLACE INTO vec_chunks (rowid, embedding, chunk_id, doc_id) VALUES (?, ?, ?, ?)`).run(
        chunk.id,
        serialized,
        chunk.id,
        chunk.docId
      );
    } else {
      // Fallback JSON storage
      db.prepare(`
        INSERT OR REPLACE INTO vec_embeddings (chunk_id, doc_id, embedding)
        VALUES (?, ?, ?)
      `).run(chunk.id, chunk.docId, JSON.stringify(embedding));
    }
  } catch (err: any) {
    console.warn('[vectorStore] Failed to store embedding vector:', err.message);
    // Store as fallback
    db.prepare(`
      INSERT OR REPLACE INTO vec_embeddings (chunk_id, doc_id, embedding)
      VALUES (?, ?, ?)
    `).run(chunk.id, chunk.docId, JSON.stringify(embedding));
  }
}

/**
 * Batch store multiple chunks with embeddings.
 */
export function storeChunksBatch(chunks: DocChunk[], embeddings: number[][]): void {
  const tx = db.transaction(() => {
    for (let i = 0; i < chunks.length; i++) {
      storeChunk(chunks[i], embeddings[i]);
    }
  });
  tx();
}

/**
 * Search for similar chunks using KNN.
 * Returns results sorted by similarity (highest first).
 */
export function searchSimilar(queryEmbedding: number[], topK = 5, filters?: { category?: string; tags?: string[] }): VectorSearchResult[] {
  if (!db) throw new Error('Database not initialized');
  ensureVectorTables();

  try {
    const vecTable = getVecTableName();
    if (vecTable === 'vec_chunks') {
      // sqlite-vec KNN search — vec0's default metric is L2; map distance to
      // a bounded, monotonic similarity (1 / (1 + d)) so scores stay in (0, 1]
      // and remain comparable with the cosine-based fallback below.
      const serialized = serializeVector(queryEmbedding);
      const results = db.prepare(`
        SELECT chunk_id, doc_id, distance
        FROM vec_chunks
        WHERE embedding MATCH ?
          AND k = ?
        ORDER BY distance ASC
      `).all(serialized, topK) as Array<{ chunk_id: string; doc_id: string; distance: number }>;

      return results.map(r => ({
        chunkId: r.chunk_id,
        docId: r.doc_id,
        score: 1 / (1 + r.distance),
        distance: r.distance,
      }));
    } else {
      // Fallback: load all embeddings and compute cosine similarity in JS
      return searchFallback(queryEmbedding, topK, filters);
    }
  } catch (err: any) {
    console.warn('[vectorStore] KNN search failed, falling back:', err.message);
    return searchFallback(queryEmbedding, topK, filters);
  }
}

/**
 * Fallback search when sqlite-vec is not available.
 * Loads embeddings from JSON storage and computes cosine similarity in JS.
 */
function searchFallback(queryEmbedding: number[], topK: number, filters?: { category?: string; tags?: string[] }): VectorSearchResult[] {
  const rows = db.prepare(`
    SELECT chunk_id, doc_id, embedding FROM vec_embeddings
  `).all() as Array<{ chunk_id: string; doc_id: string; embedding: string }>;

  const results: VectorSearchResult[] = [];

  for (const row of rows) {
    // Apply filters
    if (filters) {
      try {
        const chunkMeta = db.prepare('SELECT metadata FROM doc_chunks WHERE id = ?').get(row.chunk_id) as { metadata: string } | undefined;
        if (chunkMeta) {
          const meta: ChunkMetadata = JSON.parse(chunkMeta.metadata);
          if (filters.category && meta.category && !meta.category.startsWith(filters.category)) {
            continue;
          }
          if (filters.tags && filters.tags.length > 0 && meta.tags) {
            const hasTag = filters.tags.some(t => meta.tags.includes(t));
            if (!hasTag) continue;
          }
        }
      } catch {}
    }

    const embedding = JSON.parse(row.embedding) as number[];
    const similarity = cosineSimilarity(queryEmbedding, embedding);
    results.push({
      chunkId: row.chunk_id,
      docId: row.doc_id,
      score: similarity,
      distance: 1 - similarity,
    });
  }

  // Sort by score descending and return top K
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, topK);
}

/**
 * Delete all chunks for a document.
 */
export function deleteChunksForDoc(docId: string): void {
  if (!db) throw new Error('Database not initialized');
  ensureVectorTables();

  // Delete from doc_chunks
  db.prepare('DELETE FROM doc_chunks WHERE docId = ?').run(docId);

  // Delete embeddings from BOTH stores: a chunk whose vec0 insert failed
  // (e.g. dimension mismatch) lives in the JSON fallback, so cleaning only
  // the "active" table would leave searchable orphan vectors behind.
  try { db.prepare('DELETE FROM vec_chunks WHERE doc_id = ?').run(docId); } catch { /* extension not loaded */ }
  try { db.prepare('DELETE FROM vec_embeddings WHERE doc_id = ?').run(docId); } catch { /* table absent */ }
}

/**
 * Get vector store statistics.
 */
export function getVectorStats(): VectorStats {
  if (!db) throw new Error('Database not initialized');

  const totalChunks = db.prepare('SELECT COUNT(*) as c FROM doc_chunks').get() as { c: number };
  const totalDocs = db.prepare('SELECT COUNT(DISTINCT docId) as c FROM doc_chunks').get() as { c: number };

  // Get vector dimension from first embedding or helper
  let vectorDimension = getVectorDimension();
  try {
    const vecTable = getVecTableName();
    if (vecTable === 'vec_chunks') {
      vectorDimension = getVectorDimension();
    } else {
      const row = db.prepare('SELECT embedding FROM vec_embeddings LIMIT 1').get() as { embedding: string } | undefined;
      if (row) {
        const arr = JSON.parse(row.embedding) as number[];
        vectorDimension = arr.length;
      }
    }
  } catch {}

  return {
    totalChunks: totalChunks.c,
    totalDocs: totalDocs.c,
    vectorDimension,
  };
}

/**
 * Get the vector table name (sqlite-vec or fallback).
 */
function getVecTableName(): string {
  if (!db) return 'vec_embeddings';
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vec_chunks'").get();
    return table ? 'vec_chunks' : 'vec_embeddings';
  } catch {
    return 'vec_embeddings';
  }
}

/**
 * Serialize a float32 vector for sqlite-vec storage.
 * sqlite-vec expects a blob of 4-byte floats.
 */
function serializeVector(vector: number[]): Buffer {
  const buf = Buffer.alloc(vector.length * 4);
  for (let i = 0; i < vector.length; i++) {
    buf.writeFloatLE(vector[i], i * 4);
  }
  return buf;
}

/**
 * Rebuild the entire vector index (re-embed all chunks).
 * This is useful when changing embedding models.
 */
export async function rebuildIndex(embedFn: (text: string) => Promise<number[]>): Promise<number> {
  if (!db) throw new Error('Database not initialized');

  const chunks = db.prepare('SELECT * FROM doc_chunks ORDER BY id').all() as DocChunk[];
  let count = 0;

  for (const chunk of chunks) {
    try {
      const embedding = await embedFn(chunk.content);
      storeChunk(chunk, embedding);
      count++;
    } catch (err) {
      console.warn(`[vectorStore] Failed to re-embed chunk ${chunk.id}:`, err);
    }
  }

  return count;
}
