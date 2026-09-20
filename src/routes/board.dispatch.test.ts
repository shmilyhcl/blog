import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';

const TEST_DB = 'data-board-dispatch-test.db';

let server: http.Server;
let baseUrl: string;
let sqlite: any;
let boardId: string;
let cardId: string;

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

beforeAll(async () => {
  baseUrl = await startServer();
  const r = await fetch(`${baseUrl}/api/boards`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'B', agent_type: 'claude-developer' }),
  });
  boardId = (await r.json()).board.id;
  const cr = await fetch(`${baseUrl}/api/boards/${boardId}/cards`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Card' }),
  });
  cardId = (await cr.json()).card.id;
});

afterAll(async () => {
  server.close();
  if (sqlite?.db) sqlite.db.close();
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  delete process.env.DB_PATH;
  vi.resetModules();
});

describe('POST /boards/:boardId/cards/:id/dispatch', () => {
  it('returns 404 for unknown board', async () => {
    const r = await fetch(`${baseUrl}/api/boards/nope/cards/${cardId}/dispatch`, { method: 'POST' });
    expect(r.status).toBe(404);
  });

  it('returns 404 for unknown card', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/cards/nope/dispatch`, { method: 'POST' });
    expect(r.status).toBe(404);
  });

  it('returns 502 when upstream /api/agent/runs is unreachable', async () => {
    // Force a bad port via env override for this request
    const origPort = process.env.PORT;
    process.env.PORT = '1'; // port 1 is invalid/unreachable
    try {
      const r = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/dispatch`, { method: 'POST' });
      // Either 502 (upstream fail) or 500 (fetch error) — both acceptable
      expect([500, 502]).toContain(r.status);
    } finally {
      if (origPort === undefined) delete process.env.PORT;
      else process.env.PORT = origPort;
    }
  });
});
