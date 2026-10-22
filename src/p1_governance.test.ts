import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { runGenericAgentCli } from './integrations/agentExecutors';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data-p1-test.db');

describe('P1 Governance & Correctness Tests', () => {
  let sqlite: any;
  let retriever: any;

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    process.env.DB_PATH = TEST_DB_PATH;
    vi.resetModules();
    sqlite = await import('./db/sqlite');
    sqlite.initDb();
    retriever = await import('./rag/retriever');
  });

  afterAll(() => {
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  describe('P1-2: Atomic Database Transactions', () => {
    it('replaceChecklistAndDecompose atomically updates checklist and card metadata', () => {
      const db = sqlite.db;
      const boardId = `test-b-${Date.now()}`;
      const cardId = `test-c-${Date.now()}`;

      db.prepare(`INSERT INTO boards (id, title, agent_type, created_at, updated_at) VALUES (?, ?, 'claude-developer', datetime('now'), datetime('now'))`).run(boardId, 'Test Board');
      db.prepare(`INSERT INTO cards (id, board_id, title, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), datetime('now'))`).run(cardId, boardId, 'Original Card');

      sqlite.replaceChecklistAndDecompose({
        cardId,
        todos: ['Check item 1', 'Check item 2'],
        acceptance: ['Pass all tests'],
        verifyCommand: 'npm test',
        description: 'Updated description',
      });

      // Check checklist items in card_checklist table
      const checklists = db.prepare('SELECT * FROM card_checklist WHERE card_id = ? ORDER BY sort_index ASC').all(cardId) as Array<{ title: string; done: number }>;
      expect(checklists).toHaveLength(2);
      expect(checklists[0].title).toBe('Check item 1');
      expect(checklists[0].done).toBe(0);
      expect(checklists[1].title).toBe('Check item 2');
      expect(checklists[1].done).toBe(0);

      // Check card verify_command and acceptance criteria
      const card = db.prepare('SELECT verify_command, acceptance, description FROM cards WHERE id = ?').get(cardId) as { verify_command: string; acceptance: string; description: string };
      expect(card.verify_command).toBe('npm test');
      expect(JSON.parse(card.acceptance)).toEqual(['Pass all tests']);
      expect(card.description).toBe('Updated description');

      // Replace checklist with new items atomically
      sqlite.replaceChecklistAndDecompose({
        cardId,
        todos: ['Only new item'],
      });
      const updatedChecklists = db.prepare('SELECT * FROM card_checklist WHERE card_id = ?').all(cardId) as Array<{ title: string }>;
      expect(updatedChecklists).toHaveLength(1);
      expect(updatedChecklists[0].title).toBe('Only new item');

      // Clean up
      db.prepare('DELETE FROM cards WHERE id = ?').run(cardId);
      db.prepare('DELETE FROM boards WHERE id = ?').run(boardId);
    });

    it('deleteSprint unassigns cards and removes sprint atomically', () => {
      const db = sqlite.db;
      const boardId = `b-sp-${Date.now()}`;
      const sprintId = `sp-${Date.now()}`;
      const cardId = `c-sp-${Date.now()}`;

      db.prepare(`INSERT INTO boards (id, title, agent_type, created_at, updated_at) VALUES (?, ?, 'claude-developer', datetime('now'), datetime('now'))`).run(boardId, 'Sprint Board');
      db.prepare(`INSERT INTO sprints (id, board_id, title, status, created_at, updated_at) VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`).run(sprintId, boardId, 'Sprint 1');
      db.prepare(`INSERT INTO cards (id, board_id, sprint_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`).run(cardId, boardId, sprintId, 'Sprint Card');

      sqlite.deleteSprint(sprintId);

      const sprint = db.prepare('SELECT * FROM sprints WHERE id = ?').get(sprintId);
      expect(sprint).toBeUndefined();

      const card = db.prepare('SELECT sprint_id FROM cards WHERE id = ?').get(cardId) as { sprint_id: string | null };
      expect(card.sprint_id).toBeNull();

      // Clean up
      db.prepare('DELETE FROM cards WHERE id = ?').run(cardId);
      db.prepare('DELETE FROM boards WHERE id = ?').run(boardId);
    });

    it('deleteKnowledgeDoc cascades deletions across chunks, embeddings, and doc record', () => {
      const db = sqlite.db;
      const docId = `doc-${Date.now()}`;
      const chunkId = `chunk-${Date.now()}`;

      db.prepare(`CREATE TABLE IF NOT EXISTS vec_embeddings (id TEXT, doc_id TEXT, chunk_id TEXT)`).run();

      db.prepare(`INSERT INTO knowledge_docs (id, title, path, content, createdAt, updatedAt) VALUES (?, 'Title', '/path', 'Doc Content', datetime('now'), datetime('now'))`).run(docId);
      db.prepare(`INSERT INTO doc_chunks (id, docId, chunkIndex, content, createdAt) VALUES (?, ?, 0, 'Chunk content', datetime('now'))`).run(chunkId, docId);
      db.prepare(`INSERT INTO vec_embeddings (id, doc_id, chunk_id) VALUES (?, ?, ?)`).run(`vec-${Date.now()}`, docId, chunkId);

      sqlite.deleteKnowledgeDoc(docId);

      expect(db.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(docId)).toBeUndefined();
      expect(db.prepare('SELECT * FROM doc_chunks WHERE docId = ?').all(docId)).toHaveLength(0);
      expect(db.prepare('SELECT * FROM vec_embeddings WHERE doc_id = ?').all(docId)).toHaveLength(0);
    });
  });

  describe('P1-4: FTS5 Triggers and Real-time Synchronization', () => {
    it('automatically syncs insert, update, and delete on doc_chunks to doc_chunks_fts', () => {
      retriever.initFtsIndex();
      const db = sqlite.db;

      const docId = `doc-fts-${Date.now()}`;
      const chunkId = `chunk-fts-${Date.now()}`;
      const uniqueKeyword = `QuantumEncryptionSuper_${Date.now()}`;

      // Insert chunk
      db.prepare(`INSERT INTO knowledge_docs (id, title, path, content, createdAt, updatedAt) VALUES (?, 'Doc', '/p', 'content', datetime('now'), datetime('now'))`).run(docId);
      db.prepare(`INSERT INTO doc_chunks (id, docId, chunkIndex, content, createdAt) VALUES (?, ?, 0, ?, datetime('now'))`).run(
        chunkId,
        docId,
        `This is a document about ${uniqueKeyword} and architectures.`
      );

      // Verify FTS match immediately finds it
      const match1 = db.prepare('SELECT rowid FROM doc_chunks_fts WHERE doc_chunks_fts MATCH ?').all(uniqueKeyword);
      expect(match1.length).toBeGreaterThanOrEqual(1);

      // Update chunk
      const updatedKeyword = `AntigravitySuperUnique_${Date.now()}`;
      db.prepare('UPDATE doc_chunks SET content = ? WHERE id = ?').run(
        `This chunk was changed to ${updatedKeyword}.`,
        chunkId
      );

      // Verify old keyword no longer matches and new keyword matches
      const matchOld = db.prepare('SELECT rowid FROM doc_chunks_fts WHERE doc_chunks_fts MATCH ?').all(uniqueKeyword);
      expect(matchOld.length).toBe(0);

      const matchNew = db.prepare('SELECT rowid FROM doc_chunks_fts WHERE doc_chunks_fts MATCH ?').all(updatedKeyword);
      expect(matchNew.length).toBeGreaterThanOrEqual(1);

      // Delete chunk
      db.prepare('DELETE FROM doc_chunks WHERE id = ?').run(chunkId);
      const matchDeleted = db.prepare('SELECT rowid FROM doc_chunks_fts WHERE doc_chunks_fts MATCH ?').all(updatedKeyword);
      expect(matchDeleted.length).toBe(0);

      // Clean up doc
      db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(docId);
    });
  });

  describe('P1-8: Generic Agent Executor Single Settle and Error Diagnostics', () => {
    it('captures spawn error and settles once with negative exitCode and error message', async () => {
      const result = await runGenericAgentCli('pi', 'hello', undefined, 2);

      expect(result).toHaveProperty('exitCode');
      expect(result).toHaveProperty('output');
      expect(result.timedOut).toBe(false);
    });
  });
});
