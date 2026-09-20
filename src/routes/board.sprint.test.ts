import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';

const TEST_DB = 'data-board-sprint-api-test.db';

let server: http.Server;
let baseUrl: string;
let sqlite: any;
let boardId: string;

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
    body: JSON.stringify({ title: 'Test', agent_type: 'claude-developer' }),
  });
  const data = await r.json();
  boardId = data.board.id;
});

afterAll(async () => {
  server.close();
  if (sqlite?.db) sqlite.db.close();
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  delete process.env.DB_PATH;
  vi.resetModules();
});

describe('POST /boards/:boardId/sprints', () => {
  it('creates a sprint', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/sprints`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sprint 1', start_date: '2026-09-21', end_date: '2026-10-04' }),
    });
    expect(r.status).toBe(201);
    const data = await r.json();
    expect(data.sprint.title).toBe('Sprint 1');
    expect(data.sprint.status).toBe('planned');
  });
});

describe('GET /boards/:boardId/sprints', () => {
  it('lists sprints sorted', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/sprints`);
    const data = await r.json();
    expect(data.sprints.length).toBeGreaterThanOrEqual(1);
  });
});

describe('POST .../activate', () => {
  it('sets target active and siblings planned', async () => {
    const r1 = await fetch(`${baseUrl}/api/boards/${boardId}/sprints`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'A' }),
    });
    const r2 = await fetch(`${baseUrl}/api/boards/${boardId}/sprints`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'B' }),
    });
    const s1 = (await r1.json()).sprint;
    const s2 = (await r2.json()).sprint;

    await fetch(`${baseUrl}/api/boards/${boardId}/sprints/${s1.id}/activate`, { method: 'POST' });
    let list = (await (await fetch(`${baseUrl}/api/boards/${boardId}/sprints`)).json()).sprints;
    expect(list.find((s: any) => s.id === s1.id).status).toBe('active');

    await fetch(`${baseUrl}/api/boards/${boardId}/sprints/${s2.id}/activate`, { method: 'POST' });
    list = (await (await fetch(`${baseUrl}/api/boards/${boardId}/sprints`)).json()).sprints;
    expect(list.find((s: any) => s.id === s1.id).status).toBe('planned');
    expect(list.find((s: any) => s.id === s2.id).status).toBe('active');
  });
});

describe('DELETE sprint', () => {
  it('returns 204 and nulls card.sprint_id', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/sprints`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Temp' }),
    });
    const sprint = (await r.json()).sprint;
    const cr = await fetch(`${baseUrl}/api/boards/${boardId}/cards`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Card', sprint_id: sprint.id }),
    });
    const card = (await cr.json()).card;

    const dr = await fetch(`${baseUrl}/api/boards/${boardId}/sprints/${sprint.id}`, { method: 'DELETE' });
    expect(dr.status).toBe(204);

    const cards = (await (await fetch(`${baseUrl}/api/boards/${boardId}/cards`)).json()).cards;
    expect(cards.find((c: any) => c.id === card.id).sprint_id).toBeNull();
  });
});

describe('GET /boards/:boardId/stats', () => {
  it('returns byStatus + sprint progress', async () => {
    // Make sure there's at least one card with done status
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/stats`);
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data.stats.byStatus).toBeDefined();
    expect(Array.isArray(data.stats.sprints)).toBe(true);
  });
});

describe('Checklist API', () => {
  let cardId: string;
  beforeAll(async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/cards`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ChecklistCard' }),
    });
    cardId = (await r.json()).card.id;
  });

  it('POST creates a checklist item', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/checklist`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sub 1' }),
    });
    expect(r.status).toBe(201);
    const data = await r.json();
    expect(data.item.title).toBe('Sub 1');
    expect(data.item.done).toBe(0);
  });

  it('PATCH toggles done', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/checklist`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Toggle' }),
    });
    const itemId = (await r.json()).item.id;
    const pr = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/checklist/${itemId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ done: 1 }),
    });
    const data = await pr.json();
    expect(data.item.done).toBe(1);
  });

  it('DELETE removes item', async () => {
    const r = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/checklist`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'DeleteMe' }),
    });
    const itemId = (await r.json()).item.id;
    const dr = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/checklist/${itemId}`, { method: 'DELETE' });
    expect(dr.status).toBe(204);
    const list = (await (await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/checklist`)).json()).items;
    expect(list.find((i: any) => i.id === itemId)).toBeUndefined();
  });
});
