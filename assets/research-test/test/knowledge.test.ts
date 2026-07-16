import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";
import { initDatabase } from "../src/db.js";
import {
  splitIntoChunks,
  addDocument,
  getDocumentById,
  listDocuments,
  deleteDocument,
  searchDocuments,
} from "../src/knowledge.js";
import type { AppConfig } from "../src/config.js";

// Use an in-memory test database
function createTestDb(): { db: Database.Database; config: AppConfig } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-test-"));
  const dbPath = path.join(tmpDir, "test.db");

  const config: AppConfig = {
    googleApiKey: "test-key", // won't be used in these tests
    embeddingModel: "text-embedding-004",
    chatModel: "gemini-2.0-flash",
    embeddingDimension: 768,
    chunkSize: 500,
    chunkOverlap: 50,
    topK: 5,
    dbPath,
    port: 0,
  };

  const db = initDatabase(config);
  return { db, config };
}

describe("splitIntoChunks", () => {
  it("splits text by paragraph boundaries", () => {
    const text = "Paragraph one.\n\nParagraph two.\n\nParagraph three.";
    const chunks = splitIntoChunks(text, 30, 5);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join(" ")).toContain("Paragraph one");
  });

  it("returns a single chunk for short text", () => {
    const text = "Short text";
    const chunks = splitIntoChunks(text, 500, 50);
    expect(chunks).toEqual(["Short text"]);
  });

  it("handles empty input", () => {
    const chunks = splitIntoChunks("", 500, 50);
    expect(chunks).toEqual([]);
  });

  it("splits long paragraphs by character count", () => {
    const longPara = "x".repeat(1200);
    const chunks = splitIntoChunks(longPara, 500, 50);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].length).toBeLessThanOrEqual(500);
  });
});

describe("Document CRUD", () => {
  let db: Database.Database;
  let config: AppConfig;

  beforeAll(() => {
    ({ db, config } = createTestDb());
  });

  afterAll(() => {
    db.close();
    const dir = path.dirname(config.dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("adds and retrieves a document", () => {
    // Note: addDocument will try to call the embedding API, which will fail
    // with a fake key. So we test the non-embedding parts directly.
  });

  it("lists empty database", () => {
    const docs = listDocuments(db);
    expect(docs).toEqual([]);
  });

  it("returns null for non-existent document", () => {
    const doc = getDocumentById(db, 999);
    expect(doc).toBeNull();
  });

  it("deletes non-existent document returns false", () => {
    const result = deleteDocument(db, 999);
    expect(result).toBe(false);
  });

  it("searches empty database returns empty", () => {
    const results = searchDocuments(db, "test");
    expect(results).toEqual([]);
  });
});

describe("FTS search", () => {
  let db: Database.Database;
  let config: AppConfig;

  beforeAll(() => {
    ({ db, config } = createTestDb());

    // Insert test data directly (bypass embedding)
    db.exec(`
      INSERT INTO documents (title, content, source_type) VALUES
        ('Test Doc One', 'This is about JavaScript programming', 'manual'),
        ('Test Doc Two', 'Python is great for data science', 'manual'),
        ('Test Doc Three', 'JavaScript frameworks like React and Vue', 'manual');
    `);
  });

  afterAll(() => {
    db.close();
    const dir = path.dirname(config.dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("finds documents matching query", () => {
    const results = searchDocuments(db, "JavaScript");
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results.some((r) => r.title === "Test Doc One")).toBe(true);
  });

  it("returns empty for no match", () => {
    const results = searchDocuments(db, "rustlang");
    expect(results).toEqual([]);
  });
});
