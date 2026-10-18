import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data-board-test.db');

describe('Board DB CRUD', () => {
  let sqlite: any;

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    process.env.DB_PATH = TEST_DB_PATH;
    vi.resetModules();
    sqlite = await import('./sqlite');
    sqlite.initDb();
  });

  afterAll(() => {
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  it('initDb creates boards and cards tables', () => {
    const tables = sqlite.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('boards','cards')").all();
    expect(tables.length).toBe(2);
  });

  it('initDb creates high-frequency query indexes', () => {
    const indexes = sqlite.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'").all().map((r: any) => r.name);
    expect(indexes).toContain('idx_logs_runId');
    expect(indexes).toContain('idx_cards_board_id');
    expect(indexes).toContain('idx_cards_sprint_id');
    expect(indexes).toContain('idx_cards_status');
    expect(indexes).toContain('idx_card_checklist_card_id');
    expect(indexes).toContain('idx_sub_tasks_runId');
  });

  it('createBoard + listBoards round-trip', () => {
    const id = sqlite.createBoard({ title: 'Test Project', agent_type: 'claude-developer' });
    const boards = sqlite.listBoards();
    expect(boards.length).toBeGreaterThanOrEqual(1);
    const found = boards.find((b: any) => b.id === id);
    expect(found?.title).toBe('Test Project');
    expect(found?.agent_type).toBe('claude-developer');
    expect(found?.sort_index).toBeGreaterThanOrEqual(0);
  });

  it('updateBoard patches title', () => {
    const id = sqlite.createBoard({ title: 'Old', agent_type: 'story' });
    sqlite.updateBoard(id, { title: 'New' });
    const b = sqlite.listBoards().find((x: any) => x.id === id);
    expect(b?.title).toBe('New');
  });

  it('deleteBoard cascades to cards', () => {
    const bid = sqlite.createBoard({ title: 'ToDelete', agent_type: 'task-automation' });
    sqlite.createCard({ board_id: bid, title: 'Card1' });
    sqlite.deleteBoard(bid);
    expect(sqlite.listCards(bid).length).toBe(0);
  });

  it('reorderBoards updates sort_index based on array order', () => {
    const a = sqlite.createBoard({ title: 'A', agent_type: 'story' });
    const b = sqlite.createBoard({ title: 'B', agent_type: 'story' });
    sqlite.reorderBoards([b, a]);
    const boards = sqlite.listBoards();
    const idxA = boards.findIndex((x: any) => x.id === a);
    const idxB = boards.findIndex((x: any) => x.id === b);
    expect(idxB).toBeLessThan(idxA);
  });

  it('createCard defaults and listCards filter by board_id', () => {
    const bid = sqlite.createBoard({ title: 'BoardForCards', agent_type: 'claude-developer' });
    sqlite.createCard({ board_id: bid, title: 'Hello' });
    const cards = sqlite.listCards(bid);
    expect(cards.length).toBe(1);
    expect(cards[0].title).toBe('Hello');
    expect(cards[0].status).toBe('backlog');
    expect(cards[0].agent_status).toBe('idle');
    expect(cards[0].grid_w).toBe(4);
    expect(cards[0].grid_h).toBe(2);
    expect(cards[0].tags).toEqual([]);
  });

  it('updateCard can patch grid position and status', () => {
    const bid = sqlite.createBoard({ title: 'GridBoard', agent_type: 'claude-developer' });
    const cid = sqlite.createCard({ board_id: bid, title: 'Movable' });
    sqlite.updateCard(cid, { grid_x: 3, grid_y: 2, status: 'in_progress' });
    const c = sqlite.listCards(bid)[0];
    expect(c.grid_x).toBe(3);
    expect(c.grid_y).toBe(2);
    expect(c.status).toBe('in_progress');
  });

  it('bulkUpdateCardsLayout updates multiple cards atomically', () => {
    const bid = sqlite.createBoard({ title: 'BulkBoard', agent_type: 'story' });
    const c1 = sqlite.createCard({ board_id: bid, title: 'C1' });
    const c2 = sqlite.createCard({ board_id: bid, title: 'C2' });
    sqlite.bulkUpdateCardsLayout([
      { id: c1, grid_x: 0, grid_y: 0, grid_w: 6, grid_h: 2 },
      { id: c2, grid_x: 6, grid_y: 0, grid_w: 4, grid_h: 3 },
    ]);
    const cards = sqlite.listCards(bid);
    const m1 = cards.find((c: any) => c.id === c1);
    const m2 = cards.find((c: any) => c.id === c2);
    expect(m1?.grid_w).toBe(6);
    expect(m2?.grid_h).toBe(3);
  });

  it('deleteCard removes the card', () => {
    const bid = sqlite.createBoard({ title: 'DelCard', agent_type: 'story' });
    const cid = sqlite.createCard({ board_id: bid, title: 'Bye' });
    sqlite.deleteCard(cid);
    expect(sqlite.listCards(bid).length).toBe(0);
  });
});
