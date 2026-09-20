import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

let sqlite: any;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-sprint-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.db');
  vi.resetModules();
  sqlite = await import('./sqlite');
  sqlite.initDb();
});

afterAll(() => {
  try { sqlite?.db?.close?.(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
  vi.resetModules();
});

beforeEach(() => {
  sqlite.db.exec('DELETE FROM card_checklist; DELETE FROM cards; DELETE FROM sprints; DELETE FROM boards;');
});

function seedBoard(): string {
  return sqlite.createBoard({ title: 'Board', agent_type: 'claude-developer' });
}

describe('createSprint', () => {
  it('creates a sprint with defaults', () => {
    const boardId = seedBoard();
    const id = sqlite.createSprint({ board_id: boardId, title: 'Sprint 1', start_date: '2026-09-21', end_date: '2026-10-04' });
    const s = sqlite.getSprint(id);
    expect(s.title).toBe('Sprint 1');
    expect(s.status).toBe('planned');
    expect(s.sort_index).toBe(0);
    expect(s.start_date).toBe('2026-09-21');
  });

  it('auto-increments sort_index within a board', () => {
    const boardId = seedBoard();
    const id1 = sqlite.createSprint({ board_id: boardId, title: 'A' });
    const id2 = sqlite.createSprint({ board_id: boardId, title: 'B' });
    expect(sqlite.getSprint(id1).sort_index).toBe(0);
    expect(sqlite.getSprint(id2).sort_index).toBe(1);
  });
});

describe('listSprints', () => {
  it('returns sprints sorted by sort_index', () => {
    const boardId = seedBoard();
    sqlite.createSprint({ board_id: boardId, title: 'A' });
    sqlite.createSprint({ board_id: boardId, title: 'B' });
    sqlite.createSprint({ board_id: boardId, title: 'C' });
    const list = sqlite.listSprints(boardId);
    expect(list.map((s: any) => s.title)).toEqual(['A', 'B', 'C']);
  });
});

describe('activateSprint', () => {
  it('sets target active and siblings back to planned (but not completed)', () => {
    const boardId = seedBoard();
    const id1 = sqlite.createSprint({ board_id: boardId, title: 'A' });
    const id2 = sqlite.createSprint({ board_id: boardId, title: 'B' });
    const id3 = sqlite.createSprint({ board_id: boardId, title: 'C' });

    sqlite.activateSprint(id1);
    expect(sqlite.getSprint(id1).status).toBe('active');
    expect(sqlite.getSprint(id2).status).toBe('planned');

    sqlite.activateSprint(id2);
    expect(sqlite.getSprint(id1).status).toBe('planned');
    expect(sqlite.getSprint(id2).status).toBe('active');

    sqlite.completeSprint(id3);
    sqlite.activateSprint(id1);
    expect(sqlite.getSprint(id1).status).toBe('active');
    expect(sqlite.getSprint(id3).status).toBe('completed');
  });
});

describe('completeSprint', () => {
  it('sets status=completed', () => {
    const boardId = seedBoard();
    const id = sqlite.createSprint({ board_id: boardId, title: 'A' });
    sqlite.completeSprint(id);
    expect(sqlite.getSprint(id).status).toBe('completed');
  });
});

describe('deleteSprint', () => {
  it('nulls out cards.sprint_id', () => {
    const boardId = seedBoard();
    const sid = sqlite.createSprint({ board_id: boardId, title: 'S' });
    const cid = sqlite.createCard({ board_id: boardId, title: 'C', sprint_id: sid });
    sqlite.deleteSprint(sid);
    const cards = sqlite.listCards(boardId);
    const card = cards.find((c: any) => c.id === cid);
    expect(card!.sprint_id).toBeNull();
  });
});

describe('cascade delete on board', () => {
  it('deleting a board deletes its sprints', () => {
    const boardId = seedBoard();
    sqlite.createSprint({ board_id: boardId, title: 'A' });
    sqlite.deleteBoard(boardId);
    expect(sqlite.listSprints(boardId)).toEqual([]);
  });
});

describe('getBoardStats', () => {
  it('returns byStatus counts and per-sprint progress', () => {
    const boardId = seedBoard();
    const sid = sqlite.createSprint({ board_id: boardId, title: 'S', start_date: '2026-09-20', end_date: '2026-10-04' });
    const cid1 = sqlite.createCard({ board_id: boardId, title: 'C1', sprint_id: sid });
    sqlite.createCard({ board_id: boardId, title: 'C2', sprint_id: sid });
    sqlite.updateCard(cid1, { status: 'done' });

    const stats = sqlite.getBoardStats(boardId);
    expect(stats.byStatus.done).toBe(1);
    expect(stats.byStatus.backlog).toBe(1);
    expect(stats.sprints).toHaveLength(1);
    expect(stats.sprints[0].total).toBe(2);
    expect(stats.sprints[0].done).toBe(1);
    expect(stats.sprints[0].progress).toBe(0.5);
    expect(typeof stats.sprints[0].remaining_days).toBe('number');
  });
});

describe('Checklist CRUD', () => {
  it('creates, lists, updates, deletes', () => {
    const boardId = seedBoard();
    const cid = sqlite.createCard({ board_id: boardId, title: 'C' });
    const id1 = sqlite.createChecklistItem({ card_id: cid, title: 'Sub 1' });
    const id2 = sqlite.createChecklistItem({ card_id: cid, title: 'Sub 2' });
    let items = sqlite.listChecklistItems(cid);
    expect(items).toHaveLength(2);
    expect(items[0].done).toBe(0);

    sqlite.updateChecklistItem(id1, { done: 1 });
    items = sqlite.listChecklistItems(cid);
    expect(items.find((i: any) => i.id === id1).done).toBe(1);

    sqlite.deleteChecklistItem(id2);
    items = sqlite.listChecklistItems(cid);
    expect(items).toHaveLength(1);
  });

  it('cascade deletes with card', () => {
    const boardId = seedBoard();
    const cid = sqlite.createCard({ board_id: boardId, title: 'C' });
    sqlite.createChecklistItem({ card_id: cid, title: 'Sub' });
    sqlite.deleteCard(cid);
    expect(sqlite.listChecklistItems(cid)).toEqual([]);
  });
});
