import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data-export-import-test.db');

describe('A3: Board Export and Import Tests', () => {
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

  it('exports board data and imports as a new isolated board with all items intact', () => {
    // 1. Setup original board
    const boardId = sqlite.createBoard({
      title: 'Original Project Board',
      agent_type: 'claude-developer',
      description: 'Test export description',
    });

    const sprintId = sqlite.createSprint({
      board_id: boardId,
      title: 'Sprint 1 Alpha',
      goal: 'Deliver MVP',
    });

    const cardId = sqlite.createCard({
      board_id: boardId,
      sprint_id: sprintId,
      title: 'Core Architecture Design',
      description: 'Implement core modules',
      status: 'in_progress',
      priority: 2,
    });

    sqlite.createChecklistItem({
      card_id: cardId,
      title: 'Item 1: Write DB schemas',
      done: 1,
      sort_index: 0,
    });

    sqlite.createChecklistItem({
      card_id: cardId,
      title: 'Item 2: Implement service endpoints',
      done: 0,
      sort_index: 1,
    });

    // 2. Export board data
    const exportData = sqlite.exportBoardData(boardId);
    expect(exportData).toBeDefined();
    expect(exportData.version).toBe(1);
    expect(exportData.board.title).toBe('Original Project Board');
    expect(exportData.sprints).toHaveLength(1);
    expect(exportData.cards).toHaveLength(1);
    expect(exportData.checklists).toHaveLength(2);

    // 3. Import board data with custom title
    const importRes = sqlite.importBoardData(exportData, 'Cloned Project Board');
    expect(importRes.boardId).toBeDefined();
    expect(importRes.boardId).not.toBe(boardId);
    expect(importRes.cardsCount).toBe(1);
    expect(importRes.sprintsCount).toBe(1);

    // 4. Verify imported board has independent, deep copied data
    const clonedBoard = sqlite.listBoards().find((b: any) => b.id === importRes.boardId);
    expect(clonedBoard).toBeDefined();
    expect(clonedBoard.title).toBe('Cloned Project Board');

    const clonedSprints = sqlite.listSprints(importRes.boardId);
    expect(clonedSprints).toHaveLength(1);
    expect(clonedSprints[0].title).toBe('Sprint 1 Alpha');
    expect(clonedSprints[0].id).not.toBe(sprintId);

    const clonedCards = sqlite.listCards(importRes.boardId);
    expect(clonedCards).toHaveLength(1);
    expect(clonedCards[0].title).toBe('Core Architecture Design');
    expect(clonedCards[0].id).not.toBe(cardId);
    expect(clonedCards[0].sprint_id).toBe(clonedSprints[0].id);

    const clonedChecklists = sqlite.listChecklistItems(clonedCards[0].id);
    expect(clonedChecklists).toHaveLength(2);
    expect(clonedChecklists[0].title).toBe('Item 1: Write DB schemas');
    expect(clonedChecklists[0].done).toBe(1);
    expect(clonedChecklists[1].title).toBe('Item 2: Implement service endpoints');
    expect(clonedChecklists[1].done).toBe(0);
  });

  it('rejects invalid import payload gracefully', () => {
    expect(() => sqlite.importBoardData({} as any)).toThrow(/Invalid board export payload/);
  });
});
