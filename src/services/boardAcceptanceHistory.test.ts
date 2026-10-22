import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data-acceptance-history-test.db');

describe('E2: Card Acceptance Multiple Rounds History', () => {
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

  it('records consecutive acceptance rounds and preserves history', () => {
    const boardId = sqlite.createBoard({ title: 'Acceptance Board', agent_type: 'claude-developer' });
    const cardId = sqlite.createCard({ board_id: boardId, title: 'Multi-round Verification Card' });

    // Round 1: Failed
    const rec1 = sqlite.recordAcceptanceHistory({
      cardId,
      runId: 'run-1',
      passed: false,
      summary: 'Unit test failed (exit 1)',
      failedCriteria: ['测试用例需全部通过'],
      results: [{ criterion: '测试用例需全部通过', passed: false, reason: '1 test failed' }],
    });

    expect(rec1.round).toBe(1);
    expect(rec1.passed).toBe(false);

    // Round 2: Passed
    const rec2 = sqlite.recordAcceptanceHistory({
      cardId,
      runId: 'run-2',
      passed: true,
      summary: 'All criteria satisfied',
      failedCriteria: [],
      results: [{ criterion: '测试用例需全部通过', passed: true }],
    });

    expect(rec2.round).toBe(2);
    expect(rec2.passed).toBe(true);

    // List history
    const history = sqlite.listAcceptanceHistory(cardId);
    expect(history).toHaveLength(2);
    expect(history[0].round).toBe(1);
    expect(history[0].passed).toBe(false);
    expect(history[0].failed_criteria).toEqual(['测试用例需全部通过']);

    expect(history[1].round).toBe(2);
    expect(history[1].passed).toBe(true);
    expect(history[1].failed_criteria).toEqual([]);

    // Delete card and check cascade
    sqlite.deleteCard(cardId);
    expect(sqlite.listAcceptanceHistory(cardId)).toHaveLength(0);
  });
});
