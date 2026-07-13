/**
 * SQLite database layer for the Assets Backend.
 *
 * Uses better-sqlite3 (synchronous, file-based) with WAL mode for
 * concurrent read/write. All tables are created idempotently.
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
  MdDocument, DocChunk, DocCategoryDef, EmbeddingCache,
  AsyncTask, UrlWatchConfig, Annotation,
  DocCategory, DocStatus, ParsingStage, TaskType, TaskStatus,
} from '../types/index.js';

export let db: Database.Database | null = null;

const DB_PATH_ENV = process.env.DB_PATH;
const DEFAULT_DB = path.resolve(process.cwd(), 'data', 'assets.db');

/** Resolve DB path: env override → default. */
function dbPath(): string {
  if (DB_PATH_ENV) return path.resolve(process.cwd(), DB_PATH_ENV);
  return DEFAULT_DB;
}

/**
 * Initialise the database connection and run schema migrations.
 * Safe to call multiple times — returns early if already connected.
 */
export function initDb(): Database.Database {
  if (db) return db;

  const p = dbPath();
  const dataDir = path.dirname(p);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

  db = new Database(p);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  createTables();
  seedDefaults();

  return db;
}

// ─── Schema ────────────────────────────────────────────────────────────────

function createTables() {
  db!.exec(`
    -- Documents table: stores full MD content + metadata
    CREATE TABLE IF NOT EXISTS documents (
      id          TEXT PRIMARY KEY,
      title       TEXT NOT NULL,
      path        TEXT NOT NULL UNIQUE,
      category    TEXT,
      content     TEXT NOT NULL DEFAULT '',
      summary     TEXT,
      wordCount   INTEGER DEFAULT 0,
      tags        TEXT DEFAULT '[]',          -- JSON string[]
      annotations TEXT DEFAULT '[]',          -- JSON Annotation[]
      status      TEXT DEFAULT 'pending',     -- DocStatus
      parseStage  TEXT DEFAULT 'idle',        -- ParsingStage
      parseError  TEXT,
      sourceType  TEXT DEFAULT 'manual',      -- 'file' | 'url' | 'manual' | 'upload'
      sourceUrl   TEXT,
      createdAt   TEXT NOT NULL,
      updatedAt   TEXT NOT NULL
    );

    -- Explicit many-to-many relationship table (better for graph queries than JSON)
    CREATE TABLE IF NOT EXISTS doc_relationships (
      id        TEXT PRIMARY KEY,
      fromDocId TEXT NOT NULL,
      toDocId   TEXT NOT NULL,
      relation  TEXT DEFAULT 'related',       -- 'related' | 'parent' | 'child' | 'duplicate'
      note      TEXT,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (fromDocId) REFERENCES documents(id) ON DELETE CASCADE,
      FOREIGN KEY (toDocId)   REFERENCES documents(id) ON DELETE CASCADE,
      UNIQUE(fromDocId, toDocId, relation)
    );

    -- Chunked text for RAG retrieval
    CREATE TABLE IF NOT EXISTS doc_chunks (
      id          TEXT PRIMARY KEY,
      docId       TEXT NOT NULL,
      chunkIndex  INTEGER NOT NULL,
      content     TEXT NOT NULL,
      metadata    TEXT,                       -- JSON ChunkMetadata
      hasEmbedding INTEGER DEFAULT 0,
      createdAt   TEXT NOT NULL,
      FOREIGN KEY (docId) REFERENCES documents(id) ON DELETE CASCADE
    );

    -- FTS5 virtual table for full-text search over chunks
    -- (created below in its own try/catch — FTS5 may not be available)

    -- Categories definition
    CREATE TABLE IF NOT EXISTS doc_categories (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      slug        TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      sortOrder   INTEGER DEFAULT 0,
      createdAt   TEXT NOT NULL
    );

    -- Embedding cache (avoid re-computing identical texts)
    CREATE TABLE IF NOT EXISTS embedding_cache (
      id         TEXT PRIMARY KEY,
      textHash   TEXT NOT NULL UNIQUE,       -- SHA-256
      embedding  TEXT NOT NULL,              -- JSON number[]
      provider   TEXT NOT NULL,
      model      TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      createdAt  TEXT NOT NULL
    );

    -- Async task queue
    CREATE TABLE IF NOT EXISTS async_tasks (
      id          TEXT PRIMARY KEY,
      type        TEXT NOT NULL,             -- TaskType
      payload     TEXT NOT NULL,             -- JSON Record<string,any>
      status      TEXT DEFAULT 'queued',     -- TaskStatus
      result      TEXT,
      docId       TEXT,
      createdAt   TEXT NOT NULL,
      startedAt   TEXT,
      completedAt TEXT,
      retryCount  INTEGER DEFAULT 0,
      maxRetries  INTEGER DEFAULT 2,
      FOREIGN KEY (docId) REFERENCES documents(id) ON DELETE SET NULL
    );

    -- URL watcher config (periodic fetch + diff)
    CREATE TABLE IF NOT EXISTS url_watches (
      id            TEXT PRIMARY KEY,
      url           TEXT NOT NULL,
      category      TEXT,
      tags          TEXT DEFAULT '[]',
      intervalSec   INTEGER DEFAULT 300,
      lastFetchAt   TEXT,
      lastHash      TEXT,
      isActive      INTEGER DEFAULT 0,
      createdAt     TEXT NOT NULL,
      updatedAt     TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_docs_status     ON documents(status);
    CREATE INDEX IF NOT EXISTS idx_docs_category   ON documents(category);
    CREATE INDEX IF NOT EXISTS idx_chunks_docId    ON doc_chunks(docId);
    CREATE INDEX IF NOT EXISTS idx_chunks_embedded ON doc_chunks(hasEmbedding);
    CREATE INDEX IF NOT EXISTS idx_tasks_status    ON async_tasks(status);
    CREATE INDEX IF NOT EXISTS idx_tasks_type      ON async_tasks(type);
    CREATE INDEX IF NOT EXISTS idx_watches_active  ON url_watches(isActive);
    CREATE INDEX IF NOT EXISTS idx_relationships   ON doc_relationships(fromDocId);
  `);

  // FTS5 — optional, fails gracefully if not compiled in
  try {
    db!.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
        content,
        content='doc_chunks',
        content_rowid='rowid'
      )
    `);
  } catch (e) {
    console.warn('[initDb] FTS5 not available, keyword search will use LIKE fallback:', (e as Error).message);
  }
}

// ─── Seed ──────────────────────────────────────────────────────────────────

function seedDefaults() {
  const count = db!.prepare('SELECT COUNT(*) as c FROM doc_categories').get() as { c: number };
  if (count.c === 0) {
    const now = new Date().toISOString();
    const defaults: Array<{ id: string; name: string; slug: string; description: string; sortOrder: number }> = [
      { id: 'cat-novel',      name: '小说',    slug: 'novel',     description: '小说创作相关文档',   sortOrder: 1 },
      { id: 'cat-reference',  name: '参考资料', slug: 'reference', description: '参考资料与素材',    sortOrder: 2 },
      { id: 'cat-research',   name: '研究',     slug: 'research',  description: '研究笔记与报告',    sortOrder: 3 },
      { id: 'cat-prompt',     name: '提示词',   slug: 'prompt',    description: 'AI 提示词模板',    sortOrder: 4 },
      { id: 'cat-template',   name: '模板',     slug: 'template',  description: '文档模板',         sortOrder: 5 },
    ];
    const stmt = db!.prepare(
      'INSERT INTO doc_categories (id, name, slug, description, sortOrder, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (const c of defaults) stmt.run(c.id, c.name, c.slug, c.description, c.sortOrder, now);
  }
}

// ─── Helper: safe JSON parse ──────────────────────────────────────────────

function safeParse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try { return JSON.parse(json) as T; } catch { return fallback; }
}

function hash(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

// ─── Document CRUD ────────────────────────────────────────────────────────

export function createDocument(doc: Partial<Omit<MdDocument, 'wordCount' | 'annotations'>> & { title: string; path: string; content?: string; tags?: string[] }): MdDocument {
  const now = new Date().toISOString();
  const id = doc.id || `doc_${now.replace(/[-:T.]/g, '').slice(0, 14)}_${Math.random().toString(36).slice(2, 8)}`;
  const tagsJson = JSON.stringify(doc.tags ?? []);

  db!.prepare(`
    INSERT INTO documents (id, title, path, category, content, summary, wordCount, tags, annotations,
                           status, parseStage, parseError, sourceType, sourceUrl, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, doc.title, doc.path, doc.category ?? null, doc.content ?? '',
    doc.summary ?? null, (doc.content ?? '').length, tagsJson,
    doc.status ?? 'pending', doc.parseStage ?? 'idle', doc.parseError ?? null,
    doc.sourceType ?? 'manual', doc.sourceUrl ?? null, doc.createdAt ?? now, doc.updatedAt ?? now
  );

  return getDocument(id)!;
}

export function getDocument(id: string): MdDocument | undefined {
  const row = db!.prepare('SELECT * FROM documents WHERE id = ?').get(id) as any;
  return row ? toDoc(row) : undefined;
}

export function getDocumentByPath(docPath: string): MdDocument | undefined {
  const row = db!.prepare('SELECT * FROM documents WHERE path = ?').get(docPath) as any;
  return row ? toDoc(row) : undefined;
}

export function listDocuments(filter?: {
  status?: DocStatus;
  category?: DocCategory | string;
  parseStage?: ParsingStage;
  tag?: string;
}): MdDocument[] {
  let sql = 'SELECT * FROM documents WHERE 1=1';
  const params: any[] = [];

  if (filter?.status)     { sql += ' AND status = ?'; params.push(filter.status); }
  if (filter?.category)   { sql += ' AND category = ?'; params.push(filter.category); }
  if (filter?.parseStage) { sql += ' AND parseStage = ?'; params.push(filter.parseStage); }

  sql += ' ORDER BY updatedAt DESC';

  const rows = db!.prepare(sql).all(...params) as any[];

  // Post-filter by tag (stored as JSON)
  let docs = rows.map(toDoc);
  if (filter?.tag) {
    docs = docs.filter(d => d.tags.includes(filter.tag!));
  }
  return docs;
}

export function updateDocument(id: string, patch: Partial<MdDocument>): MdDocument | undefined {
  const existing = getDocument(id);
  if (!existing) return undefined;

  const fields: string[] = [];
  const values: any[] = [];

  const set = (key: string, val: any) => {
    fields.push(`${key} = ?`);
    values.push(val);
  };

  if (patch.title !== undefined)       set('title', patch.title);
  if (patch.content !== undefined)     { set('content', patch.content); set('wordCount', patch.content.trim().split(/\s+/).filter(Boolean).length); }
  if (patch.summary !== undefined)     set('summary', patch.summary);
  if (patch.category !== undefined)    set('category', patch.category);
  if (patch.status !== undefined)      set('status', patch.status);
  if (patch.parseStage !== undefined)  set('parseStage', patch.parseStage);
  if (patch.parseError !== undefined)  set('parseError', patch.parseError);
  if (patch.sourceUrl !== undefined)   set('sourceUrl', patch.sourceUrl);
  if (patch.tags !== undefined)        set('tags', JSON.stringify(patch.tags));
  if (patch.annotations !== undefined) set('annotations', JSON.stringify(patch.annotations));

  if (fields.length === 0) return existing;

  set('updatedAt', new Date().toISOString());
  values.push(id);

  db!.prepare(`UPDATE documents SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getDocument(id)!;
}

export function deleteDocument(id: string): void {
  db!.prepare('DELETE FROM documents WHERE id = ?').run(id);
}

function toDoc(row: any): MdDocument {
  return {
    id: row.id,
    title: row.title,
    path: row.path,
    category: row.category as DocCategory | null,
    content: row.content,
    summary: row.summary,
    wordCount: row.wordCount,
    tags: safeParse<string[]>(row.tags, []),
    annotations: safeParse<Annotation[]>(row.annotations, []),
    relatedDocIds: [],  // resolved via doc_relationships
    status: row.status as DocStatus,
    parseStage: row.parseStage as ParsingStage,
    parseError: row.parseError,
    sourceType: row.sourceType as MdDocument['sourceType'],
    sourceUrl: row.sourceUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ─── Document Relationships ───────────────────────────────────────────────

export function addRelationship(fromDocId: string, toDocId: string, relation?: string, note?: string): void {
  const id = `rel_${hash(fromDocId + toDocId + (relation || 'related')).slice(0, 16)}`;
  db!.prepare(`
    INSERT OR IGNORE INTO doc_relationships (id, fromDocId, toDocId, relation, note, createdAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, fromDocId, toDocId, relation ?? 'related', note ?? null, new Date().toISOString());
}

export function removeRelationship(fromDocId: string, toDocId: string, relation?: string): void {
  db!.prepare('DELETE FROM doc_relationships WHERE fromDocId = ? AND toDocId = ? AND relation = ?')
    .run(fromDocId, toDocId, relation ?? 'related');
}

export function getRelatedDocs(docId: string): Array<{ docId: string; relation: string; note: string | null }> {
  return db!.prepare(
    'SELECT toDocId as docId, relation, note FROM doc_relationships WHERE fromDocId = ?'
  ).all(docId) as any[];
}

/** Resolve relatedDocIds for a document (populates the field on reads). */
export function resolveRelatedIds(docId: string): string[] {
  const rows = getRelatedDocs(docId);
  return rows.map(r => r.docId);
}

// ─── Chunks (RAG) ─────────────────────────────────────────────────────────

export function createChunk(chunk: Omit<DocChunk, 'createdAt'>): void {
  db!.prepare(`
    INSERT INTO doc_chunks (id, docId, chunkIndex, content, metadata, hasEmbedding, createdAt)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(
    chunk.id, chunk.docId, chunk.chunkIndex, chunk.content,
    JSON.stringify(chunk.metadata ?? {}), new Date().toISOString()
  );
}

export function bulkCreateChunks(chunks: Omit<DocChunk, 'createdAt'>[]): void {
  const insert = db!.prepare(`
    INSERT INTO doc_chunks (id, docId, chunkIndex, content, metadata, hasEmbedding, createdAt)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  const tx = db!.transaction((rows: typeof chunks) => {
    const now = new Date().toISOString();
    for (const c of rows) {
      insert.run(c.id, c.docId, c.chunkIndex, c.content, JSON.stringify(c.metadata ?? {}), now);
    }
  });
  tx(chunks);
}

export function getChunks(docId: string): DocChunk[] {
  const rows = db!.prepare(
    'SELECT * FROM doc_chunks WHERE docId = ? ORDER BY chunkIndex ASC'
  ).all(docId) as any[];
  return rows.map(r => ({
    id: r.id, docId: r.docId, chunkIndex: r.chunkIndex, content: r.content,
    embedding: null,  // embeddings stored separately, not inline
    metadata: { ...safeParse(r.metadata, {}), docTitle: '', category: null, tags: [], sourceType: 'manual' },
    createdAt: r.createdAt,
  }));
}

export function getUnembeddedChunks(docId?: string): DocChunk[] {
  let sql = 'SELECT * FROM doc_chunks WHERE hasEmbedding = 0';
  const params: any[] = [];
  if (docId) { sql += ' AND docId = ?'; params.push(docId); }
  sql += ' ORDER BY createdAt ASC';
  return db!.prepare(sql).all(...params) as any[];
}

export function markChunkEmbedded(chunkId: string): void {
  db!.prepare('UPDATE doc_chunks SET hasEmbedding = 1 WHERE id = ?').run(chunkId);
}

// ─── Categories ───────────────────────────────────────────────────────────

export function listCategories(): DocCategoryDef[] {
  return db!.prepare('SELECT * FROM doc_categories ORDER BY sortOrder ASC, name ASC').all() as DocCategoryDef[];
}

export function createCategory(cat: Omit<DocCategoryDef, 'createdAt'>): void {
  db!.prepare(
    'INSERT OR IGNORE INTO doc_categories (id, name, slug, description, sortOrder, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(cat.id, cat.name, cat.slug, cat.description, cat.sortOrder, new Date().toISOString());
}

export function deleteCategory(id: string): void {
  db!.prepare('DELETE FROM doc_categories WHERE id = ?').run(id);
}

// ─── Embedding Cache ──────────────────────────────────────────────────────

export function getCachedEmbedding(text: string): number[] | null {
  const row = db!.prepare('SELECT embedding FROM embedding_cache WHERE textHash = ?').get(hash(text)) as { embedding: string } | undefined;
  if (!row) return null;
  try { return JSON.parse(row.embedding); } catch { return null; }
}

export function setCachedEmbedding(text: string, embedding: number[], provider: string, model: string): void {
  db!.prepare(`
    INSERT OR REPLACE INTO embedding_cache (id, textHash, embedding, provider, model, dimensions, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    hash(text), hash(text), JSON.stringify(embedding),
    provider, model, embedding.length, new Date().toISOString()
  );
}

// ─── Async Task Queue ─────────────────────────────────────────────────────

export function createTask(task: Partial<Omit<AsyncTask, 'createdAt' | 'status' | 'retryCount'>> & { type: AsyncTask['type']; payload?: unknown; maxRetries?: number }): AsyncTask {
  const now = new Date().toISOString();
  db!.prepare(`
    INSERT INTO async_tasks (id, type, payload, status, result, docId, createdAt, startedAt, completedAt, retryCount, maxRetries)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    task.id || `task_${Date.now()}`, task.type, JSON.stringify(task.payload ?? {}), 'queued',
    task.result ?? null, task.docId ?? null, now, null, null, 0, task.maxRetries ?? 2
  );
  return getTask(task.id || `task_${Date.now()}`)!;
}

export function getTask(id: string): AsyncTask | undefined {
  const row = db!.prepare('SELECT * FROM async_tasks WHERE id = ?').get(id) as any;
  return row ? toTask(row) : undefined;
}

export function listTasks(filter?: { type?: TaskType; status?: TaskStatus; docId?: string }): AsyncTask[] {
  let sql = 'SELECT * FROM async_tasks WHERE 1=1';
  const params: any[] = [];
  if (filter?.type)   { sql += ' AND type = ?'; params.push(filter.type); }
  if (filter?.status) { sql += ' AND status = ?'; params.push(filter.status); }
  if (filter?.docId)  { sql += ' AND docId = ?'; params.push(filter.docId); }
  sql += ' ORDER BY createdAt DESC';
  return db!.prepare(sql).all(...params).map(toTask) as AsyncTask[];
}

export function updateTask(id: string, patch: Partial<AsyncTask>): void {
  const fields: string[] = [];
  const values: any[] = [];

  const set = (key: string, val: any) => { fields.push(`${key} = ?`); values.push(val); };
  if (patch.status !== undefined)      set('status', patch.status);
  if (patch.result !== undefined)      set('result', patch.result);
  if (patch.startedAt !== undefined)   set('startedAt', patch.startedAt);
  if (patch.completedAt !== undefined) set('completedAt', patch.completedAt);
  if (patch.retryCount !== undefined)  set('retryCount', patch.retryCount);
  if (patch.docId !== undefined)       set('docId', patch.docId);

  if (fields.length === 0) return;
  values.push(id);
  db!.prepare(`UPDATE async_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function getNextQueuedTask(): AsyncTask | undefined {
  const row = db!.prepare(
    "SELECT * FROM async_tasks WHERE status = 'queued' ORDER BY createdAt ASC LIMIT 1"
  ).get() as any;
  return row ? toTask(row) : undefined;
}

function toTask(row: any): AsyncTask {
  return {
    id: row.id, type: row.type, payload: safeParse(row.payload, {}),
    status: row.status, result: row.result, docId: row.docId,
    createdAt: row.createdAt, startedAt: row.startedAt, completedAt: row.completedAt,
    retryCount: row.retryCount, maxRetries: row.maxRetries,
  };
}

// ─── URL Watch Config ─────────────────────────────────────────────────────

export function createUrlWatch(config: Partial<Omit<UrlWatchConfig, 'createdAt' | 'updatedAt'>> & { url: string }): UrlWatchConfig {
  const now = new Date().toISOString();
  const id = config.id || `watch_${hash(config.url).slice(0, 12)}`;
  db!.prepare(`
    INSERT OR REPLACE INTO url_watches (id, url, category, tags, intervalSec, lastFetchAt, lastHash, isActive, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, config.url, config.category ?? null, JSON.stringify(config.tags ?? []),
    config.intervalSeconds ?? 300, config.lastFetchAt ?? null,
    config.lastContentHash ?? null, config.isActive !== false ? 1 : 0, now, now
  );
  return getUrlWatch(id)!;
}

export function getUrlWatch(id: string): UrlWatchConfig | undefined {
  const row = db!.prepare('SELECT * FROM url_watches WHERE id = ?').get(id) as any;
  return row ? toWatch(row) : undefined;
}

export function listUrlWatches(activeOnly?: boolean): UrlWatchConfig[] {
  const sql = activeOnly
    ? "SELECT * FROM url_watches WHERE isActive = 1 ORDER BY updatedAt DESC"
    : 'SELECT * FROM url_watches ORDER BY updatedAt DESC';
  return db!.prepare(sql).all().map(toWatch) as UrlWatchConfig[];
}

export function updateUrlWatch(id: string, patch: Partial<UrlWatchConfig>): void {
  const existing = getUrlWatch(id);
  if (!existing) return;

  const fields: string[] = [];
  const values: any[] = [];

  const set = (key: string, val: any) => { fields.push(`${key} = ?`); values.push(val); };
  if (patch.url !== undefined)          set('url', patch.url);
  if (patch.category !== undefined)     set('category', patch.category);
  if (patch.tags !== undefined)         set('tags', JSON.stringify(patch.tags));
  if (patch.intervalSeconds !== undefined) set('intervalSec', patch.intervalSeconds);
  if (patch.lastFetchAt !== undefined)  set('lastFetchAt', patch.lastFetchAt);
  if (patch.lastContentHash !== undefined) set('lastHash', patch.lastContentHash);
  if (patch.isActive !== undefined)     set('isActive', patch.isActive ? 1 : 0);
  if (fields.length === 0) return;

  set('updatedAt', new Date().toISOString());
  values.push(id);
  db!.prepare(`UPDATE url_watches SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteUrlWatch(id: string): void {
  db!.prepare('DELETE FROM url_watches WHERE id = ?').run(id);
}

export function getActiveWatchesDueNow(): UrlWatchConfig[] {
  const now = Math.floor(Date.now() / 1000);
  return db!.prepare(`
    SELECT * FROM url_watches
    WHERE isActive = 1
      AND (lastFetchAt IS NULL OR (strftime('%s', lastFetchAt) + intervalSec) <= ?)
    ORDER BY lastFetchAt ASC
  `).all(now).map(toWatch) as UrlWatchConfig[];
}

function toWatch(row: any): UrlWatchConfig {
  return {
    id: row.id, url: row.url, category: row.category as DocCategory | null,
    tags: safeParse<string[]>(row.tags, []), intervalSeconds: row.intervalSec,
    lastFetchAt: row.lastFetchAt, lastContentHash: row.lastHash,
    isActive: !!row.isActive, createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

// ─── Stats ────────────────────────────────────────────────────────────────

export function getStats(): {
  totalDocs: number; byStatus: Record<string, number>;
  totalChunks: number; embeddedChunks: number;
  queuedTasks: number; activeWatches: number;
} {
  const totalDocs = (db!.prepare('SELECT COUNT(*) as c FROM documents').get() as { c: number }).c;
  const byStatusRows = db!.prepare('SELECT status, COUNT(*) as c FROM documents GROUP BY status').all() as any[];
  const byStatus: Record<string, number> = {};
  for (const r of byStatusRows) byStatus[r.status] = r.c;

  const totalChunks = (db!.prepare('SELECT COUNT(*) as c FROM doc_chunks').get() as { c: number }).c;
  const embeddedChunks = (db!.prepare('SELECT COUNT(*) as c FROM doc_chunks WHERE hasEmbedding = 1').get() as { c: number }).c;
  const queuedTasks = (db!.prepare("SELECT COUNT(*) as c FROM async_tasks WHERE status = 'queued'").get() as { c: number }).c;
  const activeWatches = (db!.prepare("SELECT COUNT(*) as c FROM url_watches WHERE isActive = 1").get() as { c: number }).c;

  return { totalDocs, byStatus, totalChunks, embeddedChunks, queuedTasks, activeWatches };
}

// ─── FTS Search (keyword, not semantic — semantic needs embeddings) ──────

export function searchKeywords(query: string, topK: number = 10): Array<{ docId: string; docTitle: string; snippet: string; score: number }> {
  // Try FTS5 first
  try {
    const rows = db!.prepare(`
      SELECT dc.docId, d.title as docTitle, snippet(doc_chunks_fts, 0, '<<<', '>>>', '...', 60) as snippet, rank as score
      FROM doc_chunks_fts
      JOIN doc_chunks dc ON doc_chunks_fts.rowid = dc.rowid
      JOIN documents d ON dc.docId = d.id
      WHERE doc_chunks_fts MATCH ?
      ORDER BY rank ASC LIMIT ?
    `).all(query, topK) as any[];
    return rows.map(r => ({ docId: r.docId, docTitle: r.docTitle, snippet: r.snippet, score: Math.abs(r.score || 0) }));
  } catch {
    // LIKE fallback
    const rows = db!.prepare(`
      SELECT dc.docId, d.title as docTitle, dc.content as snippet
      FROM doc_chunks dc JOIN documents d ON dc.docId = d.id
      WHERE dc.content LIKE ? LIMIT ?
    `).all(`%${query}%`, topK) as any[];
    return rows.map(r => ({ docId: r.docId, docTitle: r.docTitle, snippet: r.snippet.slice(0, 120) + '...', score: 1 }));
  }
}
