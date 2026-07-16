/**
 * Knowledge base CRUD operations.
 * Handles document storage, chunking, and embedding.
 */

import Database from "better-sqlite3";
import type { AppConfig } from "./config.js";
import { embedText } from "./embedder.js";

export interface Document {
  id: number;
  title: string;
  content: string;
  url: string | null;
  sourceType: "manual" | "scraped";
  createdAt: string;
  updatedAt: string;
}

export interface Chunk {
  id: number;
  docId: number;
  text: string;
  chunkIndex: number;
}

/**
 * Split a document into overlapping chunks by character count.
 * Attempts to break on paragraph boundaries when possible.
 */
export function splitIntoChunks(
  text: string,
  chunkSize: number,
  overlap: number
): string[] {
  const chunks: string[] = [];
  const paragraphs = text.split(/\n\n+/);

  let currentChunk = "";

  for (const para of paragraphs) {
    if ((currentChunk + para).length > chunkSize && currentChunk.length > 0) {
      chunks.push(currentChunk.trim());
      // Keep overlap: take the last `overlap` chars of the previous chunk
      currentChunk = currentChunk.slice(-overlap) + para;
    } else {
      currentChunk = currentChunk + "\n\n" + para;
    }
  }

  // Push the final chunk
  if (currentChunk.trim()) {
    chunks.push(currentChunk.trim());
  }

  // Fallback: if a single chunk exceeds the limit (e.g., one giant paragraph),
  // do a hard character split
  if (chunks.length === 1 && chunks[0].length > chunkSize) {
    const text = chunks[0];
    chunks.length = 0;
    for (let i = 0; i < text.length; i += chunkSize - overlap) {
      chunks.push(text.slice(i, i + chunkSize).trim());
    }
  }

  return chunks;
}

/**
 * Add a new markdown document to the knowledge base.
 * Automatically chunks and embeds the content.
 */
export async function addDocument(
  db: Database.Database,
  config: AppConfig,
  title: string,
  content: string,
  sourceType: "manual" | "scraped" = "manual",
  url: string | null = null
): Promise<Document> {
  const stmt = db.prepare(
    "INSERT INTO documents (title, content, url, source_type) VALUES (?, ?, ?, ?)"
  );
  const result = stmt.run(title, content, url, sourceType);
  const docId = result.lastInsertRowid as number;

  // Split into chunks and embed
  const chunks = splitIntoChunks(content, config.chunkSize, config.chunkOverlap);
  const insertChunk = db.prepare(
    "INSERT INTO chunks (doc_id, text, chunk_index, embedding) VALUES (?, ?, ?, ?)"
  );

  const insertMany = db.transaction((rows: { doc_id: number; text: string; chunk_index: number; embedding: Buffer }[]) => {
    for (const row of rows) {
      insertChunk.run(row.doc_id, row.text, row.chunk_index, row.embedding);
    }
  });

  const rows = [];
  for (let i = 0; i < chunks.length; i++) {
    const embedding = await embedText(config, chunks[i]);
    rows.push({
      doc_id: docId,
      text: chunks[i],
      chunk_index: i,
      embedding: embedding.buffer as Buffer,
    });
  }
  insertMany(rows);

  return getDocumentById(db, docId)!;
}

/**
 * Get a document by its ID.
 */
export function getDocumentById(
  db: Database.Database,
  id: number
): Document | null {
  const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;

  return {
    id: row.id as number,
    title: row.title as string,
    content: row.content as string,
    url: (row.url as string) || null,
    sourceType: (row.source_type as "manual" | "scraped") ?? "manual",
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/**
 * List all documents, ordered by creation date (newest first).
 */
export function listDocuments(db: Database.Database): Document[] {
  const rows = db.prepare(
    "SELECT * FROM documents ORDER BY created_at DESC"
  ).all() as Record<string, unknown>[];

  return rows.map((row) => ({
    id: row.id as number,
    title: row.title as string,
    content: row.content as string,
    url: (row.url as string) || null,
    sourceType: (row.source_type as "manual" | "scraped") ?? "manual",
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }));
}

/**
 * Delete a document and all its associated chunks.
 */
export function deleteDocument(db: Database.Database, id: number): boolean {
  const doc = getDocumentById(db, id);
  if (!doc) return false;

  const deleteChunks = db.prepare("DELETE FROM chunks WHERE doc_id = ?");
  const deleteDoc = db.prepare("DELETE FROM documents WHERE id = ?");

  const tx = db.transaction(() => {
    deleteChunks.run(id);
    deleteDoc.run(id);
  });
  tx();

  return true;
}

/**
 * Search documents by full-text query using FTS5.
 * Returns document IDs and relevance scores.
 */
export function searchDocuments(db: Database.Database, query: string): Array<{
  id: number;
  title: string;
  score: number;
}> {
  const rows = db
    .prepare(
      `
    SELECT d.id, d.title, bm25(documents_fts) as score
    FROM documents_fts
    JOIN documents d ON d.id = documents_fts.rowid
    WHERE documents_fts MATCH ?
    ORDER BY score
    LIMIT 10
  `
    )
    .all(query) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: row.id as number,
    title: row.title as string,
    score: row.score as number,
  }));
}
