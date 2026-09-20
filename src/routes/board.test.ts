import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';

const TEST_DB = 'data-board-api-test.db';

let server: http.Server;
let baseUrl: string;
let sqlite: any;

async function startServer() {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  process.env.DB_PATH = TEST_DB;
  vi.resetModules();

  sqlite = await import('../db/sqlite');
  sqlite.initDb();

  const boardRoutesMod = await import('./board');
  const app = express();
  app.use(express.json());
  app.use('/api/boards', boardRoutesMod.default);

  return new Promise<string>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as any;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

describe('Board API', () => {
  beforeAll(async () => {
    baseUrl = await startServer();
  });

  afterAll(async () => {
    await new Promise(r => server.close(r));
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  // ─── Boards ──────────────────────────────────────────────────────────────

  it('POST /api/boards — creates a board', async () => {
    const res = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sprint Board', agent_type: 'claude-developer', description: 'Desc' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.board).toBeDefined();
    expect(data.board.title).toBe('Sprint Board');
    expect(data.board.agent_type).toBe('claude-developer');
    expect(data.board.id).toMatch(/^board_/);
  });

  it('GET /api/boards — lists boards', async () => {
    const res = await fetch(`${baseUrl}/api/boards`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data.boards)).toBe(true);
    expect(data.boards.length).toBeGreaterThanOrEqual(1);
  });

  it('PATCH /api/boards/:id — updates a board', async () => {
    // Get the board id from the list
    const listRes = await fetch(`${baseUrl}/api/boards`);
    const listData = await listRes.json();
    const boardId = listData.boards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Updated Title' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.board.title).toBe('Updated Title');
  });

  it('POST /api/boards/reorder — reorders boards', async () => {
    // Create a second board
    await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Board 2', agent_type: 'story' }),
    });

    const listRes = await fetch(`${baseUrl}/api/boards`);
    const listData = await listRes.json();
    const ids = listData.boards.map((b: any) => b.id).reverse();

    const res = await fetch(`${baseUrl}/api/boards/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);

    // Verify order changed
    const afterRes = await fetch(`${baseUrl}/api/boards`);
    const afterData = await afterRes.json();
    expect(afterData.boards[0].id).toBe(ids[0]);
  });

  it('DELETE /api/boards/:id — deletes a board', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards`);
    const listData = await listRes.json();
    const boardId = listData.boards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${boardId}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
  });

  it('POST /api/boards — rejects invalid agent_type', async () => {
    const res = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bad', agent_type: 'invalid-type' }),
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('agent_type');
  });

  // ─── Cards ───────────────────────────────────────────────────────────────

  let testBoardId: string;

  it('sets up a board for card tests', async () => {
    const res = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Card Test Board', agent_type: 'task-automation' }),
    });
    const data = await res.json();
    testBoardId = data.board.id;
  });

  it('POST /api/boards/:boardId/cards — creates a card', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Card 1', description: 'Card desc' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.card).toBeDefined();
    expect(data.card.title).toBe('Card 1');
    expect(data.card.id).toMatch(/^card_/);
  });

  it('GET /api/boards/:boardId/cards — lists cards', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data.cards)).toBe(true);
    expect(data.cards.length).toBeGreaterThanOrEqual(1);
  });

  it('PATCH /api/boards/:boardId/cards/:id — updates a card', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listData = await listRes.json();
    const cardId = listData.cards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Updated Card', status: 'in_progress' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.card.title).toBe('Updated Card');
    expect(data.card.status).toBe('in_progress');
  });

  it('POST /api/boards/:boardId/cards/bulk-update-layout — bulk updates layout', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listData = await listRes.json();
    const cardId = listData.cards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/bulk-update-layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ id: cardId, grid_x: 5, grid_y: 10, grid_w: 6, grid_h: 3 }] }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);

    // Verify layout changed
    const afterRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const afterData = await afterRes.json();
    const card = afterData.cards.find((c: any) => c.id === cardId);
    expect(card.grid_x).toBe(5);
    expect(card.grid_y).toBe(10);
    expect(card.grid_w).toBe(6);
    expect(card.grid_h).toBe(3);
  });

  it('DELETE /api/boards/:boardId/cards/:id — deletes a card', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listData = await listRes.json();
    const cardId = listData.cards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
  });
});
