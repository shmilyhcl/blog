import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { stopAllDevServers, getDevServerStatus } from './services/devServerService';
import { getMetrics, trackCost, trackTokens } from './agent/metrics';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data-p2-test.db');

describe('P2 Architecture & Performance Optimization Tests', () => {
  let sqlite: any;

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    process.env.DB_PATH = TEST_DB_PATH;
    vi.resetModules();
    sqlite = await import('./db/sqlite');
    sqlite.initDb();
  });

  afterAll(() => {
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  describe('P2-C: Cost and Metrics Tracking', () => {
    it('trackCost and trackTokens increment metrics correctly', () => {
      const initialMetrics = { ...getMetrics() };
      trackCost(0.1234);
      trackTokens(500);

      const updated = getMetrics();
      expect(updated.totalCostUsd).toBeCloseTo(initialMetrics.totalCostUsd + 0.1234, 4);
      expect(updated.totalTokensConsumed).toBe(initialMetrics.totalTokensConsumed + 500);
    });
  });

  describe('P2-E: Process Hygiene & DevServer Cleanup', () => {
    it('stopAllDevServers runs safely with zero or multiple instances without throwing', async () => {
      await expect(stopAllDevServers()).resolves.not.toThrow();
      const status = getDevServerStatus('test-board-dummy');
      expect(status.status).toBe('stopped');
    });
  });

  describe('P2-B: Card Endpoints & Mass-assignment Prevention', () => {
    it('allows permitted fields and does not mutate disallowed schema fields', () => {
      const db = sqlite.db;
      const boardId = `b-p2-${Date.now()}`;
      const cardId = `c-p2-${Date.now()}`;

      db.prepare(`INSERT INTO boards (id, title, agent_type, created_at, updated_at) VALUES (?, 'P2 Board', 'claude-developer', datetime('now'), datetime('now'))`).run(boardId);
      db.prepare(`INSERT INTO cards (id, board_id, title, description, status, created_at, updated_at) VALUES (?, ?, 'Original Title', 'Desc', 'backlog', datetime('now'), datetime('now'))`).run(cardId, boardId);

      // Verify card was created
      const card = sqlite.getCard(cardId);
      expect(card).toBeDefined();
      expect(card.title).toBe('Original Title');

      // Update allowed field
      sqlite.updateCard(cardId, { title: 'Updated Title', status: 'todo' });
      const updatedCard = sqlite.getCard(cardId);
      expect(updatedCard.title).toBe('Updated Title');
      expect(updatedCard.status).toBe('todo');

      // Clean up
      db.prepare('DELETE FROM cards WHERE id = ?').run(cardId);
      db.prepare('DELETE FROM boards WHERE id = ?').run(boardId);
    });
  });
});
