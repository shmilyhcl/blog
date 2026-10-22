import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data-archive-trash-test.db');

describe('C1: Card Archive and Trash / Undo Lifecycle', () => {
  let sqlite: any;

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    process.env.DB_PATH = TEST_DB_PATH;
    vi.resetModules();
    sqlite = await import('../db/sqlite');
    sqlite.initDb();
  });

  afterAll(() => {
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  it('filters out archived and trashed cards from normal board list', () => {
    const boardId = sqlite.createBoard({ title: 'Archive Board', agent_type: 'claude-developer' });
    const cardNormal = sqlite.createCard({ board_id: boardId, title: 'Normal Active Card' });
    const cardArchived = sqlite.createCard({ board_id: boardId, title: 'Archived Card' });
    const cardTrash = sqlite.createCard({ board_id: boardId, title: 'Trashed Card' });

    sqlite.archiveCard(cardArchived);
    sqlite.trashCard(cardTrash);

    // 1. Normal list
    const activeCards = sqlite.listCards(boardId);
    expect(activeCards.map((c: any) => c.id)).toEqual([cardNormal]);

    // 2. Archive list
    const archivedCards = sqlite.listCards(boardId, { archived: true });
    expect(archivedCards.map((c: any) => c.id)).toEqual([cardArchived]);

    // 3. Trash list
    const trashedCards = sqlite.listCards(boardId, { trash: true });
    expect(trashedCards.map((c: any) => c.id)).toEqual([cardTrash]);

    // 4. Unarchive
    sqlite.unarchiveCard(cardArchived);
    expect(sqlite.listCards(boardId).map((c: any) => c.id)).toContain(cardArchived);

    // 5. Restore from trash
    sqlite.restoreCard(cardTrash);
    expect(sqlite.listCards(boardId).map((c: any) => c.id)).toContain(cardTrash);

    // 6. Trash and empty trash
    sqlite.trashCard(cardTrash);
    sqlite.emptyTrash(boardId);
    expect(sqlite.getCard(cardTrash)).toBeFalsy();
  });
});
