/**
 * Document Manager — handles MD file read/write, categories, annotations, and relationships.
 * All file operations are restricted to the knowledge base directory.
 */
import fs from 'fs';
import path from 'path';
import { db } from '../db/sqlite';
import { KnowledgeDoc, Annotation, KnowledgeCategory } from '../types';

// Safety: all file operations must be under this directory
const KNOWLEDGE_BASE_DIR = path.resolve(process.cwd(), 'assets', 'knowledge');
const DOCS_DIR = path.join(KNOWLEDGE_BASE_DIR, 'docs');
const CATEGORIES_DIR = path.join(KNOWLEDGE_BASE_DIR, 'categories');

/**
 * Initialize knowledge base directories.
 */
export function initKnowledgeBase(): void {
  if (!fs.existsSync(KNOWLEDGE_BASE_DIR)) {
    fs.mkdirSync(KNOWLEDGE_BASE_DIR, { recursive: true });
  }
  if (!fs.existsSync(DOCS_DIR)) {
    fs.mkdirSync(DOCS_DIR, { recursive: true });
  }
  if (!fs.existsSync(CATEGORIES_DIR)) {
    fs.mkdirSync(CATEGORIES_DIR, { recursive: true });
  }

  // Initialize database tables
  if (!db) throw new Error('Database not initialized');

  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_docs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      category TEXT,
      content TEXT NOT NULL,
      wordCount INTEGER DEFAULT 0,
      source TEXT DEFAULT 'manual',
      sourceUrl TEXT,
      tags TEXT DEFAULT '[]',
      annotations TEXT DEFAULT '[]',
      relatedDocIds TEXT DEFAULT '[]',
      status TEXT DEFAULT 'active',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parentPath TEXT,
      description TEXT DEFAULT '',
      sortOrder INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );
  `);
}

/**
 * Resolve and validate a path within the knowledge base.
 * Throws if the resolved path escapes the knowledge base directory.
 */
function resolveSafePath(relativePath: string): string {
  const resolved = path.resolve(KNOWLEDGE_BASE_DIR, relativePath);
  if (!resolved.startsWith(KNOWLEDGE_BASE_DIR)) {
    throw new Error(`Path traversal attempt: ${relativePath}`);
  }
  return resolved;
}

// ─── Document CRUD ──────────────────────────────────────────────────────────

export function listDocs(filters?: { category?: string; status?: string; tag?: string }): KnowledgeDoc[] {
  if (!db) throw new Error('Database not initialized');

  let sql = 'SELECT * FROM knowledge_docs WHERE 1=1';
  const params: any[] = [];

  if (filters?.category) {
    sql += ' AND (category = ? OR category LIKE ?)';
    params.push(filters.category, filters.category + '/%');
  }
  if (filters?.status) {
    sql += ' AND status = ?';
    params.push(filters.status);
  }
  if (filters?.tag) {
    sql += ' AND tags LIKE ?';
    params.push(`%${filters.tag}%`);
  }

  sql += ' ORDER BY updatedAt DESC';

  const rows = db.prepare(sql).all(...params) as any[];
  return rows.map(parseDoc);
}

export function getDoc(id: string): KnowledgeDoc | null {
  if (!db) throw new Error('Database not initialized');
  const row = db.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(id) as any;
  return row ? parseDoc(row) : null;
}

export function getDocByPath(docPath: string): KnowledgeDoc | null {
  if (!db) throw new Error('Database not initialized');
  const row = db.prepare('SELECT * FROM knowledge_docs WHERE path = ?').get(docPath) as any;
  return row ? parseDoc(row) : null;
}

export function createDoc(doc: Omit<KnowledgeDoc, 'createdAt' | 'updatedAt'>): KnowledgeDoc {
  if (!db) throw new Error('Database not initialized');

  const now = new Date().toISOString();
  const filePath = resolveSafePath(doc.path);

  // Write file to disk
  fs.writeFileSync(filePath, doc.content, 'utf-8');

  const id = doc.id || `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  db.prepare(`
    INSERT INTO knowledge_docs (id, title, path, category, content, wordCount, source, sourceUrl, tags, annotations, relatedDocIds, status, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    doc.title,
    doc.path,
    doc.category || null,
    doc.content,
    doc.wordCount || doc.content.length,
    doc.source || 'manual',
    doc.sourceUrl || null,
    JSON.stringify(doc.tags || []),
    JSON.stringify(doc.annotations || []),
    JSON.stringify(doc.relatedDocIds || []),
    doc.status || 'active',
    now,
    now
  );

  return { ...doc, id, createdAt: now, updatedAt: now };
}

export function updateDoc(id: string, patch: Partial<KnowledgeDoc>): KnowledgeDoc | null {
  if (!db) throw new Error('Database not initialized');

  const existing = getDoc(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const updates: string[] = [];
  const values: any[] = [];

  if (patch.title !== undefined) { updates.push('title = ?'); values.push(patch.title); }
  if (patch.content !== undefined) {
    updates.push('content = ?');
    updates.push('wordCount = ?');
    values.push(patch.content);
    values.push(patch.content.length);
  }
  if (patch.category !== undefined) { updates.push('category = ?'); values.push(patch.category); }
  if (patch.tags !== undefined) { updates.push('tags = ?'); values.push(JSON.stringify(patch.tags)); }
  if (patch.annotations !== undefined) { updates.push('annotations = ?'); values.push(JSON.stringify(patch.annotations)); }
  if (patch.relatedDocIds !== undefined) { updates.push('relatedDocIds = ?'); values.push(JSON.stringify(patch.relatedDocIds)); }
  if (patch.status !== undefined) { updates.push('status = ?'); values.push(patch.status); }
  if (patch.sourceUrl !== undefined) { updates.push('sourceUrl = ?'); values.push(patch.sourceUrl); }

  if (updates.length === 0) return existing;

  updates.push('updatedAt = ?');
  values.push(now);
  values.push(id);

  db.prepare(`UPDATE knowledge_docs SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  // Update file if content changed
  if (patch.content !== undefined) {
    const filePath = resolveSafePath(patch.path || existing.path);
    fs.writeFileSync(filePath, patch.content, 'utf-8');
  }

  return getDoc(id);
}

export function deleteDoc(id: string): boolean {
  if (!db) throw new Error('Database not initialized');

  const doc = getDoc(id);
  if (!doc) return false;

  // Delete file
  try {
    const filePath = resolveSafePath(doc.path);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn('[docManager] Failed to delete file:', err);
  }

  db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(id);
  return true;
}

// ─── Annotations ────────────────────────────────────────────────────────────

export function addAnnotation(docId: string, annotation: Omit<Annotation, 'id' | 'createdAt'>): Annotation | null {
  const doc = getDoc(docId);
  if (!doc) return null;

  const newAnnotation: Annotation = {
    ...annotation,
    id: `ann_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
    createdAt: new Date().toISOString(),
  };

  const annotations = [...doc.annotations, newAnnotation];
  updateDoc(docId, { annotations });

  return newAnnotation;
}

export function removeAnnotation(docId: string, annotationId: string): boolean {
  const doc = getDoc(docId);
  if (!doc) return false;

  const annotations = doc.annotations.filter(a => a.id !== annotationId);
  updateDoc(docId, { annotations });
  return true;
}

// ─── Document Relationships ─────────────────────────────────────────────────

export function relateDocs(docId: string, relatedDocId: string): boolean {
  const doc = getDoc(docId);
  if (!doc) return false;

  const relatedDocIds = [...new Set([...doc.relatedDocIds, relatedDocId])];
  updateDoc(docId, { relatedDocIds });
  return true;
}

export function unrelateDocs(docId: string, relatedDocId: string): boolean {
  const doc = getDoc(docId);
  if (!doc) return false;

  const relatedDocIds = doc.relatedDocIds.filter(id => id !== relatedDocId);
  updateDoc(docId, { relatedDocIds });
  return true;
}

// ─── Categories ─────────────────────────────────────────────────────────────

export function listCategories(): KnowledgeCategory[] {
  if (!db) throw new Error('Database not initialized');

  const rows = db.prepare('SELECT * FROM knowledge_categories ORDER BY sortOrder ASC, name ASC').all() as any[];
  return rows.map(r => ({
    ...r,
    parentPath: r.parentPath || null,
    description: r.description || '',
  }));
}

export function buildCategoryTree(): Array<KnowledgeCategory & { children: any[]; docCount: number }> {
  const categories = listCategories();
  const tree: Array<any> = [];

  // Count docs per category
  const docCounts = new Map<string, number>();
  if (db) {
    const rows = db.prepare('SELECT category, COUNT(*) as count FROM knowledge_docs WHERE category IS NOT NULL GROUP BY category').all() as Array<{ category: string; count: number }>;
    for (const row of rows) {
      docCounts.set(row.category, row.count);
    }
  }

  // Build tree
  const byParent = new Map<string | null, KnowledgeCategory[]>();
  for (const cat of categories) {
    const parent = cat.parentPath;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent)!.push(cat);
  }

  function buildNode(cat: KnowledgeCategory): any {
    const children = (byParent.get(cat.name) || []).map(buildNode);
    return {
      ...cat,
      children,
      docCount: docCounts.get(cat.name) || 0,
    };
  }

  for (const cat of byParent.get(null) || []) {
    tree.push(buildNode(cat));
  }

  return tree;
}

export function createCategory(cat: Omit<KnowledgeCategory, 'createdAt'>): KnowledgeCategory {
  if (!db) throw new Error('Database not initialized');

  const id = cat.id || `cat_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO knowledge_categories (id, name, parentPath, description, sortOrder, createdAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, cat.name, cat.parentPath || null, cat.description || '', cat.sortOrder || 0, now);

  // Create directory
  if (cat.parentPath) {
    const dirPath = path.resolve(CATEGORIES_DIR, cat.parentPath, cat.name);
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  } else {
    const dirPath = path.resolve(CATEGORIES_DIR, cat.name);
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  }

  return { ...cat, id, createdAt: now };
}

export function updateCategory(id: string, patch: Partial<KnowledgeCategory>): KnowledgeCategory | null {
  if (!db) throw new Error('Database not initialized');

  const updates: string[] = [];
  const values: any[] = [];

  if (patch.name !== undefined) { updates.push('name = ?'); values.push(patch.name); }
  if (patch.parentPath !== undefined) { updates.push('parentPath = ?'); values.push(patch.parentPath); }
  if (patch.description !== undefined) { updates.push('description = ?'); values.push(patch.description); }
  if (patch.sortOrder !== undefined) { updates.push('sortOrder = ?'); values.push(patch.sortOrder); }

  if (updates.length === 0) return null;

  values.push(id);
  db.prepare(`UPDATE knowledge_categories SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  return listCategories().find(c => c.id === id) || null;
}

export function deleteCategory(id: string): boolean {
  if (!db) throw new Error('Database not initialized');
  db.prepare('DELETE FROM knowledge_categories WHERE id = ?').run(id);
  return true;
}

// ─── File Scanning ──────────────────────────────────────────────────────────

/**
 * Scan the docs directory for new/updated MD files.
 */
export function scanDocsForNew(): Array<{ path: string; title: string; content: string }> {
  if (!fs.existsSync(DOCS_DIR)) return [];

  const results: Array<{ path: string; title: string; content: string }> = [];
  scanDir(DOCS_DIR, results, '');
  return results;
}

function scanDir(dir: string, results: Array<any>, prefix: string): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanDir(fullPath, results, prefix ? `${prefix}/${entry.name}` : entry.name);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const content = fs.readFileSync(fullPath, 'utf-8');
      // Extract title from first heading or filename
      const titleMatch = content.match(/^#\s+(.+)$/m);
      const title = titleMatch ? titleMatch[1].trim() : entry.name.replace('.md', '');
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;

      results.push({ path: relativePath, title, content });
    }
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function parseDoc(row: any): KnowledgeDoc {
  return {
    ...row,
    tags: safeJsonParse(row.tags, []),
    annotations: safeJsonParse(row.annotations, []),
    relatedDocIds: safeJsonParse(row.relatedDocIds, []),
  };
}

function safeJsonParse(json: string | null | undefined, fallback: any): any {
  if (!json) return fallback;
  try {
    return JSON.parse(json);
  } catch {
    return fallback;
  }
}
