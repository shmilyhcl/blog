import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

const llmState = vi.hoisted(() => ({
  lastPrompt: '',
  respond: '{}',
}));

vi.mock('../llm', () => ({
  callUnifiedLlm: vi.fn(async ({ prompt }: any) => {
    llmState.lastPrompt = prompt;
    return llmState.respond;
  }),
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

let pipeline: typeof import('./pipeline');
let sqlite: any;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.db');
  vi.resetModules();
  sqlite = await import('../db/sqlite');
  sqlite.initDb();
  pipeline = await import('./pipeline');
});

afterAll(() => {
  try { sqlite?.db?.close?.(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
  vi.resetModules();
});

beforeEach(() => {
  sqlite.db.exec('DELETE FROM cards; DELETE FROM boards; DELETE FROM runs; DELETE FROM logs;');
  llmState.respond = '{}';
  llmState.lastPrompt = '';
});

function seedDispatchedCard(acceptance: string[]): { cardId: string; runId: string } {
  const boardId = sqlite.createBoard({ title: 'B', agent_type: 'claude-developer' });
  const cardId = sqlite.createCard({ board_id: boardId, title: '实现登录', description: 'JWT 登录', acceptance });
  const runId = 'run-' + Math.random().toString(36).slice(2, 7);
  sqlite.createRun({
    id: runId, agentType: 'claude-developer', targetGoal: '实现登录', status: 'completed',
    maxTime: 100, maxTokens: 1000, maxChats: 5, currentTokens: 0, currentChats: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  sqlite.createLog({
    id: 'log1', runId, sender: 'result', message: '已实现 JWT 登录并通过测试',
    isSafe: true, requiresApproval: false, isApproved: true, timestamp: new Date().toISOString(),
  });
  sqlite.updateCardAgent(cardId, { agent_run_id: runId, agent_status: 'running' });
  return { cardId, runId };
}

describe('judgeAcceptance', () => {
  it('passes the card when all criteria are met', async () => {
    const { cardId, runId } = seedDispatchedCard(['支持登录', '支持登出']);
    llmState.respond = JSON.stringify({
      results: [
        { criterion: '支持登录', passed: true },
        { criterion: '支持登出', passed: true },
      ],
      summary: '全部达成',
    });
    const verdict = await pipeline.judgeAcceptance(cardId, runId);
    expect(verdict.passed).toBe(true);
    expect(verdict.summary).toBe('全部达成');
  });

  it('fails closed with the unmet criteria listed', async () => {
    const { cardId, runId } = seedDispatchedCard(['支持登录', '支持登出']);
    llmState.respond = JSON.stringify({
      results: [
        { criterion: '支持登录', passed: true },
        { criterion: '支持登出', passed: false, reason: '未实现' },
      ],
      summary: '部分达成',
    });
    const verdict = await pipeline.judgeAcceptance(cardId, runId);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedCriteria[0]).toContain('支持登出');
    expect(verdict.failedCriteria[0]).toContain('未实现');
  });

  it('fails closed when the judge returns nothing usable', async () => {
    const { cardId, runId } = seedDispatchedCard(['支持登录']);
    llmState.respond = 'not json at all';
    const verdict = await pipeline.judgeAcceptance(cardId, runId);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedCriteria[0]).toContain('人工复核');
  });

  it('carries the run summary for cards without acceptance criteria', async () => {
    const { cardId, runId } = seedDispatchedCard([]);
    const verdict = await pipeline.judgeAcceptance(cardId, runId);
    expect(verdict.passed).toBe(true);
    expect(verdict.summary).toContain('已实现 JWT 登录');
  });
});

describe('settleDispatchedCard', () => {
  it('marks done and passes when acceptance passes', async () => {
    const { cardId, runId } = seedDispatchedCard(['支持登录']);
    llmState.respond = JSON.stringify({
      results: [{ criterion: '支持登录', passed: true }],
      summary: '验收通过',
    });
    await pipeline.settleDispatchedCard(cardId, runId);
    const card = sqlite.getCard(cardId);
    expect(card.status).toBe('done');
    expect(card.agent_status).toBe('completed');
    expect(card.agent_summary).toBe('验收通过');
  });

  it('sends failed runs to review instead of done', async () => {
    const { cardId, runId } = seedDispatchedCard([]);
    sqlite.updateRun({ id: runId, status: 'failed' });
    await pipeline.settleDispatchedCard(cardId, runId);
    const card = sqlite.getCard(cardId);
    expect(card.status).toBe('review');
    expect(card.agent_status).toBe('failed');
  });

  it('persists per-criterion verdicts on the card for board visibility', async () => {
    const { cardId, runId } = seedDispatchedCard(['支持登录', '支持登出']);
    llmState.respond = JSON.stringify({
      results: [
        { criterion: '支持登录', passed: true },
        { criterion: '支持登出', passed: false, reason: '缺失' },
      ],
      summary: '部分达成',
    });
    await pipeline.settleDispatchedCard(cardId, runId);
    const card = sqlite.getCard(cardId);
    expect(card.status).toBe('review');
    expect(card.agent_summary).toContain('1/2');
    expect(card.acceptance_results).toHaveLength(2);
    expect(card.acceptance_results[0]).toMatchObject({ criterion: '支持登录', passed: true });
    expect(card.acceptance_results[1]).toMatchObject({ criterion: '支持登出', passed: false, reason: '缺失' });
  });
});
