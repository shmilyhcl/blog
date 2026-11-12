/**
 * Readiness Gate (就绪门) tests — batch context assessment, fail-open on gate
 * failure, and the clarify waiting/resume state machine.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

const llmState = vi.hoisted(() => ({
  respond: '{}',
}));

vi.mock('../llm', () => ({
  callUnifiedLlm: vi.fn(async () => llmState.respond),
  extractJsonFromLlm: (raw: string, fallback: any) => {
    try { return JSON.parse(raw); } catch { return fallback; }
  },
  selectModelForTask: () => 'mock',
  getGenAi: vi.fn(),
  safeJsonParse: JSON.parse,
  getFallbackProvider: () => 'mock',
  handleLlmFailure: vi.fn(() => null),
  MAX_LLM_FAILURES_BEFORE_FALLBACK: 3,
  llmFailureCount: new Map(),
}));

let sqlite: any;
let gate: typeof import('./readinessGate');
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readiness-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'readiness.db');
  sqlite = await import('../db/sqlite');
  gate = await import('./readinessGate');
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  llmState.respond = '{}';
});

describe('readinessGate', () => {
  it('parses batch verdicts into a per-card map', async () => {
    const b = sqlite.createBoard({ title: 'G', agent_type: 'claude' });
    const c1 = sqlite.createCard({ board_id: b, title: '明确的卡', status: 'todo' });
    const c2 = sqlite.createCard({ board_id: b, title: '模糊的卡', status: 'todo' });

    llmState.respond = JSON.stringify({
      assessments: [
        { cardId: c1, ready: true, missing: [], questions: [] },
        { cardId: c2, ready: false, missing: ['目录', '凭据'], questions: ['代码在哪个仓库？', 'API key 从哪读取？'] },
      ],
    });

    const map = await gate.assessCardsReadiness([
      { id: c1, title: '明确的卡' },
      { id: c2, title: '模糊的卡' },
    ]);
    expect(map.size).toBe(2);
    expect(map.get(c1)!.ready).toBe(true);
    expect(map.get(c2)!.ready).toBe(false);
    expect(map.get(c2)!.questions).toHaveLength(2);
  });

  it('fails open: an unusable gate reply yields an empty map (never throws)', async () => {
    llmState.respond = '这不是JSON';
    const map = await gate.assessCardsReadiness([{ id: 'x', title: 't' }]);
    expect(map.size).toBe(0);
  });

  it('recheck: waiting card + user answers in comments → ready clears the state', async () => {
    const b = sqlite.createBoard({ title: 'G2', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '对接支付', status: 'backlog' });
    sqlite.updateCard(cardId, { clarify_state: 'waiting', clarify_questions: ['用哪家支付？'] });
    sqlite.addCardComment(cardId, 'shmily', '用微信支付，目录 src/payments，验收：沙箱支付成功', 'local');

    llmState.respond = JSON.stringify({
      assessments: [{ cardId, ready: true, missing: [], questions: [] }],
    });
    const { assessment, card } = await gate.recheckCardReadiness(b, cardId);
    expect(assessment?.ready).toBe(true);
    expect(card!.clarify_state).toBe('none');
    expect(card!.clarify_questions).toBeNull();
    expect(card!.agent_summary).toContain('解除等待');
  });

  it('recheck: still unclear → stays waiting, questions refreshed, comment appended', async () => {
    const b = sqlite.createBoard({ title: 'G3', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '迁移数据库', status: 'todo' });

    llmState.respond = JSON.stringify({
      assessments: [{ cardId, ready: false, missing: ['目标库'], questions: ['迁到 MySQL 还是 PG？'] }],
    });
    const { assessment, card } = await gate.recheckCardReadiness(b, cardId);
    expect(assessment?.ready).toBe(false);
    expect(card!.clarify_state).toBe('waiting');
    expect(card!.clarify_questions).toEqual(['迁到 MySQL 还是 PG？']);
    const comments = sqlite.listCardComments(cardId);
    expect(comments.some((c: any) => c.content.includes('迁到 MySQL'))).toBe(true);
  });
});
