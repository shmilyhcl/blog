/**
 * Project Kickoff Pipeline (K0) tests — 拉取待办→拆分（Sprint 归置）→派发→
 * Sprint 自动完结。LLM decomposition is mocked like the fleet test.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

const llmState = vi.hoisted(() => ({
  multiRespond: '{}',
  singleRespond: '{}',
  gateRespond: '{}',
}));

const dispatchCalls = vi.hoisted(() => ({
  items: [] as Array<{ boardId: string; cardId: string; executor: string; nodeId?: string }>,
}));

vi.mock('../llm', () => ({
  callUnifiedLlm: vi.fn(async ({ prompt }: { prompt: string }) => {
    // Route by prompt marker: readiness gate / multi-role Router / single decompose.
    if (prompt.includes('就绪门')) return llmState.gateRespond;
    return prompt.includes('Router')
      ? llmState.multiRespond
      : llmState.singleRespond;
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

let sqlite: any;
let kickoff: typeof import('./projectKickoffService');
let sprintService: typeof import('./sprintService');
let queueMod: typeof import('./boardDispatchQueue');
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kickoff-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'kickoff.db');
  sqlite = await import('../db/sqlite');
  kickoff = await import('./projectKickoffService');
  sprintService = await import('./sprintService');
  queueMod = await import('./boardDispatchQueue');

  queueMod.boardDispatchQueue.setExecutor(async (task: any) => {
    dispatchCalls.items.push(task);
    sqlite.updateCardAgent(task.cardId, {
      agent_status: 'running',
      agent_run_id: `run-${task.cardId}`,
    });
    return { runId: `run-${task.cardId}`, executor: task.executor, workingDir: tmpDir };
  });
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  dispatchCalls.items = [];
  llmState.multiRespond = '{}';
  llmState.singleRespond = '{}';
  llmState.gateRespond = '{}';
  queueMod.boardDispatchQueue._resetForTest();
  for (const n of sqlite.listAgentNodes()) sqlite.deleteAgentNode(n.id);
});

describe('projectKickoffService.runProjectKickoff', () => {
  it('pulls todos → decomposes each (Sprint 归置) → dispatches to workers', async () => {
    sqlite.createAgentNode({
      id: 'kf-node', name: 'Kickoff Worker', transport: 'local',
      executor: 'claude', roles: ['general', 'frontend', 'backend'], daily_max_runs: 50,
    });
    const boardId = sqlite.createBoard({ title: 'K0 Board', agent_type: 'claude', working_dir: tmpDir });

    // Two fresh todos: one cross-end (→ multi-role DAG), one simple (→ single)
    const epicId = sqlite.createCard({
      board_id: boardId,
      title: '前后端实现用户中心功能模块',
      description: '跨端协同的大任务',
      status: 'backlog',
    });
    const simpleId = sqlite.createCard({
      board_id: boardId,
      title: '修复登录页报错',
      description: '小修',
      status: 'todo',
    });

    llmState.multiRespond = JSON.stringify({
      apiContract: 'GET /api/user',
      subCards: [{
        role: 'backend',
        title: '[后端] 用户接口',
        description: '实现接口',
        todos: ['建表', '写接口'],
        acceptance: ['GET /api/user 200'],
        dependsOnRoles: [],
      }],
    });
    llmState.singleRespond = JSON.stringify({
      todos: ['修登录页'], acceptance: ['登录页不再报错'],
      plan: 'p', verifyCommand: null,
    });

    const result = await kickoff.runProjectKickoff(boardId);

    // Sprint created & activated, both cards placed into it
    const sprint = sqlite.getSprint(result.sprintId);
    expect(sprint.status).toBe('active');
    expect(sqlite.getCard(epicId).sprint_id).toBe(result.sprintId);
    expect(sqlite.getCard(simpleId).sprint_id).toBe(result.sprintId);

    // Epic → multi-role DAG with a sub-card dispatched; simple → single dispatch
    expect(result.items).toHaveLength(2);
    const epicItem = result.items.find(i => i.cardId === epicId)!;
    const simpleItem = result.items.find(i => i.cardId === simpleId)!;
    expect(epicItem.mode).toBe('multi');
    expect(epicItem.subCardIds!.length).toBe(1);
    expect(simpleItem.mode).toBe('single');

    const dispatched = result.dispatchedCardIds;
    expect(dispatched).toContain(simpleId);
    expect(dispatched).toContain(epicItem.subCardIds![0]);
    expect(dispatchCalls.items.length).toBeGreaterThanOrEqual(2);

    // Sub-card inherits the sprint and parent wiring
    const subCard = sqlite.getCard(epicItem.subCardIds![0]);
    expect(subCard.parent_card_id).toBe(epicId);
    expect(subCard.sprint_id).toBe(result.sprintId);
  });

  it('never re-decomposes a mother card that already has sub-cards', async () => {
    sqlite.createAgentNode({
      id: 'kf-node2', name: 'Worker 2', transport: 'local',
      executor: 'claude', roles: ['general'], daily_max_runs: 50,
    });
    const boardId = sqlite.createBoard({ title: 'K0 Re-run Board', agent_type: 'claude', working_dir: tmpDir });
    const parentId = sqlite.createCard({ board_id: boardId, title: '母卡功能模块', status: 'todo' });
    sqlite.createCard({ board_id: boardId, title: '子卡', status: 'todo', parent_card_id: parentId });

    llmState.singleRespond = JSON.stringify({
      todos: ['做'], acceptance: ['做完'],
      plan: 'p', verifyCommand: null,
    });

    const result = await kickoff.runProjectKickoff(boardId);
    expect(result.candidateCount).toBe(0);
    expect(result.items).toHaveLength(0);
  });

  it('gates unclear cards (不盲目): parks them waiting with questions, never dispatches', async () => {
    sqlite.createAgentNode({
      id: 'kf-node3', name: 'Worker 3', transport: 'local',
      executor: 'claude', roles: ['general'], daily_max_runs: 50,
    });
    const boardId = sqlite.createBoard({ title: 'K0 Gate Board', agent_type: 'claude', working_dir: tmpDir });
    const clearId = sqlite.createCard({ board_id: boardId, title: '修复登录页报错', description: '在 src/pages/login.tsx，报错日志如下……', status: 'todo' });
    const vagueId = sqlite.createCard({ board_id: boardId, title: '优化一下系统', description: '', status: 'backlog' });

    llmState.gateRespond = JSON.stringify({
      assessments: [
        { cardId: clearId, ready: true, missing: [], questions: [] },
        { cardId: vagueId, ready: false, missing: ['目标范围', '验收方式'], questions: ['要优化哪个模块、衡量指标是什么？', '目标代码目录在哪里？'] },
      ],
    });
    llmState.singleRespond = JSON.stringify({ todos: ['修'], acceptance: ['修好'], plan: 'p', verifyCommand: null });

    const result = await kickoff.runProjectKickoff(boardId);

    // Unclear card: parked, never dispatched, questions persisted as comment
    expect(result.waitingItems).toHaveLength(1);
    expect(result.waitingItems[0].cardId).toBe(vagueId);
    expect(result.waitingItems[0].newlyWaiting).toBe(true);
    const vague = sqlite.getCard(vagueId);
    expect(vague.clarify_state).toBe('waiting');
    expect(vague.clarify_questions).toHaveLength(2);
    expect(result.dispatchedCardIds).not.toContain(vagueId);
    const comments = sqlite.listCardComments(vagueId);
    expect(comments.some((c: any) => c.content.includes('要优化哪个模块'))).toBe(true);

    // Clear card: passed the gate, decomposed & dispatched
    expect(result.items).toHaveLength(1);
    expect(result.items[0].cardId).toBe(clearId);
    expect(result.dispatchedCardIds).toContain(clearId);
    expect(sqlite.getCard(clearId).clarify_state).toBe('none');
  });

  it('resumes a waiting card automatically once context arrives (渐进完善)', async () => {
    sqlite.createAgentNode({
      id: 'kf-node4', name: 'Worker 4', transport: 'local',
      executor: 'claude', roles: ['general'], daily_max_runs: 50,
    });
    const boardId = sqlite.createBoard({ title: 'K0 Resume Board', agent_type: 'claude', working_dir: tmpDir });
    const waitingId = sqlite.createCard({ board_id: boardId, title: '接入微信支付能力', status: 'backlog' });
    // Previous round parked it; since then the user answered in the comment feed
    sqlite.updateCard(waitingId, { clarify_state: 'waiting', clarify_questions: ['用哪家支付？'] });
    sqlite.addCardComment(waitingId, 'shmily', '用微信支付，目录 src/payments，验收：沙箱支付成功', 'local');

    llmState.gateRespond = JSON.stringify({
      assessments: [{ cardId: waitingId, ready: true, missing: [], questions: [] }],
    });
    llmState.singleRespond = JSON.stringify({ todos: ['接支付'], acceptance: ['沙箱支付成功'], plan: 'p', verifyCommand: null });

    const result = await kickoff.runProjectKickoff(boardId);
    expect(result.waitingItems).toHaveLength(0);
    expect(result.dispatchedCardIds).toContain(waitingId);
    const card = sqlite.getCard(waitingId);
    expect(card.clarify_state).toBe('none');
    expect(card.clarify_questions).toBeNull();
    expect(card.agent_summary).toContain('解除等待');
  });

  it('parks decomposed cards for confirmation when the gate is on (⑥)', async () => {
    sqlite.createAgentNode({
      id: 'gate-node', name: 'Gate Worker', transport: 'local',
      executor: 'claude', roles: ['general'], daily_max_runs: 50,
    });
    const boardId = sqlite.createBoard({ title: 'Gate Board', agent_type: 'claude', working_dir: tmpDir });
    const cardId = sqlite.createCard({ board_id: boardId, title: '修复登录页报错', status: 'todo' });

    sqlite.setSetting && sqlite.setSetting('kickoff_confirm_decompose', '1');
    llmState.gateRespond = JSON.stringify({ assessments: [{ cardId, ready: true, missing: [], questions: [] }] });
    llmState.singleRespond = JSON.stringify({ todos: ['修'], acceptance: ['修好'], plan: 'p', verifyCommand: null });

    const result = await kickoff.runProjectKickoff(boardId, { mode: 'single' });

    // 拆解完成但不派发，父卡标「拆解待确认」
    expect(result.dispatchedCardIds).toHaveLength(0);
    const card = sqlite.getCard(cardId);
    expect(card.agent_summary).toContain('拆解待确认');
    expect(result.items[0].dispatchedCardIds).toHaveLength(0);

    // 确认后派发
    const { confirmDispatchChildren } = kickoff as any;
    const confirmed = await confirmDispatchChildren(boardId, cardId);
    expect(confirmed.dispatchedCardIds).toContain(cardId);
    expect(sqlite.getCard(cardId).agent_summary).toContain('拆解已确认');
  });

  it('completes the sprint automatically when its last card is done', () => {    const boardId = sqlite.createBoard({ title: 'K0 Sprint Board', agent_type: 'claude', working_dir: tmpDir });
    const { id: sprintId } = sprintService.ensureActiveSprint(boardId);
    // createCard returns the id string directly
    const c1 = sqlite.createCard({ board_id: boardId, title: '任务1', status: 'done', sprint_id: sprintId });
    const c2 = sqlite.createCard({ board_id: boardId, title: '任务2', status: 'in_progress', sprint_id: sprintId });

    expect(sprintService.maybeCompleteSprint(boardId, sprintId)).toBe(false);
    sqlite.updateCard(c2, { status: 'done' });
    expect(sprintService.maybeCompleteSprint(boardId, sprintId)).toBe(true);
    expect(sqlite.getSprint(sprintId).status).toBe('completed');
    expect(sqlite.getCard(c1).status).toBe('done');
  });
});
