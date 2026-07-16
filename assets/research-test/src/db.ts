/**
 * SQLite database initialization and schema management.
 * Uses better-sqlite3 for synchronous database operations
 * and sqlite-vec for vector similarity search.
 */

import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import * as sqliteVec from "sqlite-vec";
import type { AppConfig } from "./config.js";

/**
 * Initialize the SQLite database with all required tables and indexes.
 * Creates the database file if it doesn't exist.
 */
export function initDatabase(config: AppConfig): Database.Database {
  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(config.dbPath);

  // Enable WAL mode for better concurrent read performance
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  // Load sqlite-vec extension for vector search
  sqliteVec.load(db);

  // Create tables
  db.exec(`
    -- Documents table: stores the original markdown documents
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      url TEXT,
      source_type TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Chunks table: stores text chunks with their vector embeddings
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING vec0(
      id INTEGER PRIMARY KEY,
      doc_id INTEGER NOT NULL,
      text TEXT,
      chunk_index INTEGER,
      embedding float[${config.embeddingDimension}]
    );

    -- FTS5 table for full-text search fallback
    CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
      title,
      content,
      content='documents',
      content_rowid='id'
    );

    -- Triggers to keep FTS index in sync
    CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
      INSERT INTO documents_fts(rowid, title, content)
      VALUES (new.id, new.title, new.content);
    END;

    CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, content)
      VALUES ('delete', old.id, old.title, old.content);
    END;

    CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, content)
      VALUES ('delete', old.id, old.title, old.content);
      INSERT INTO documents_fts(rowid, title, content)
      VALUES (new.id, new.title, new.content);
    END;
  `);

  return db;
}
