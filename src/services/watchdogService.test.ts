/**
 * M5 batch tests — watchdog stall detection (with notification discipline),
 * per-role capability scoring + E8 node exclusion, ccusage parsing, and the
 * one-shot machine-switch retry on run failure.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

const notifyCalls = vi.hoisted(() => ({ items: [] as any[] }));

vi.mock('../integrations/notify', () => ({
  notifyFeishu: vi.fn(async (title: string, lines: string[], opts?: any) => {
    notifyCalls.items.push({ title, lines, opts });
    return true;
  }),
}));

const llmState = vi.hoisted(() => ({ respond: '{}' }));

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
let watchdog: typeof import('./watchdogService');
let fleet: typeof import('./agentFleetService');
let usageSync: typeof import('./usageSyncService');
let queueMod: typeof import('./boardDispatchQueue');
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm5-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'm5.db');
  sqlite = await import('../db/sqlite');
  watchdog = await import('./watchdogService');
  fleet = await import('./agentFleetService');
  usageSync = await import('./usageSyncService');
  queueMod = await import('./boardDispatchQueue');
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  notifyCalls.items = [];
  llmState.respond = '{}';
  queueMod.boardDispatchQueue._resetForTest();
  for (const n of sqlite.listAgentNodes()) sqlite.deleteAgentNode(n.id);
  // Deep isolation: boards cascade cards; runs & logs removed explicitly so
  // previous tests' long-running runs can't leak into sweeps.
  for (const r of sqlite.getRuns()) sqlite.deleteRun(r.id);
  for (const b of sqlite.listBoards()) sqlite.deleteBoard(b.id);
});

function seedRunningCard(opts: { silentMinutes: number; nodeId?: string }) {
  const boardId = sqlite.createBoard({ title: `M5 ${Math.random()}`, agent_type: 'claude', working_dir: tmpDir });
  const cardId = sqlite.createCard({ board_id: boardId, title: '长任务', status: 'in_progress' });
  const runId = `run-m5-${Math.random().toString(36).slice(2, 7)}`;
  const old = new Date(Date.now() - opts.silentMinutes * 60000).toISOString();
  sqlite.createRun({
    id: runId, agentType: 'claude-developer', targetGoal: 'go', status: 'running',
    maxTime: 3600, maxTokens: 0, maxChats: 0, currentTokens: 0, currentChats: 1,
    createdAt: old, updatedAt: old,
    card_id: cardId, node_id: opts.nodeId || null,
  } as any);
  sqlite.createLog({
    id: `log-${Math.random().toString(36).slice(2, 6)}`, runId, sender: 'system',
    message: 'started', isSafe: true, requiresApproval: false, isApproved: true, timestamp: old,
  });
  sqlite.updateCardAgent(cardId, { agent_status: 'running', agent_run_id: runId });
  return { cardId, runId, boardId };
}

describe('watchdog stall detection (M5)', () => {
  it('flags + notifies a silent run once; second sweep within the hour does not re-notify', async () => {
    const { cardId, runId } = seedRunningCard({ silentMinutes: 40 });

    const first = await watchdog.watchdogSweep();
    expect(first.stalled).toContain(runId);
    const card = sqlite.getCard(cardId);
    expect(card.agent_summary).toContain('Watchdog');
    expect(notifyCalls.items).toHaveLength(1);

    // Second sweep immediately: still stalled, but notification suppressed
    const second = await watchdog.watchdogSweep();
    expect(second.stalled).toContain(runId);
    expect(notifyCalls.items).toHaveLength(1); // 通知纪律: ≤1/hour/run
  });

  it('does not flag fresh runs', async () => {
    seedRunningCard({ silentMinutes: 1 });
    const r = await watchdog.watchdogSweep();
    expect(r.stalled).toHaveLength(0);
    expect(notifyCalls.items).toHaveLength(0);
  });
});

describe('per-role capability scoring + E8 exclusion (M5)', () => {
  it('prefers the node with winning history for that role; excludes failed nodes on demand', () => {
    const a = sqlite.createAgentNode({ id: 'role-a', name: 'RoleA', transport: 'local', executor: 'claude', roles: ['backend'], daily_max_runs: 50 });
    const b = sqlite.createAgentNode({ id: 'role-b', name: 'RoleB', transport: 'local', executor: 'claude', roles: ['backend'], daily_max_runs: 50 });

    // A: 3 backend wins; B: no backend history (global fallback would favor B's freshness — equal here)
    sqlite.recordAgentNodeRoleStats(a.id, 'backend', true, 300, 1000);
    sqlite.recordAgentNodeRoleStats(a.id, 'backend', true, 300, 1000);
    sqlite.recordAgentNodeRoleStats(a.id, 'backend', true, 300, 1000);

    const pick = fleet.selectBestNodeForCard({ title: '实现接口', agent_role: 'backend' }, null);
    expect(pick.node.id).toBe(a.id);

    // E8: exclude the just-failed node → the other one wins
    const alt = fleet.selectBestNodeForCard({ title: '实现接口', agent_role: 'backend' }, null, new Map(), { excludeNodeIds: [a.id] });
    expect(alt.node.id).toBe(b.id);

    // stats surface shape (used by GET /agent-nodes & fleet panel badges)
    const stats = sqlite.getNodeRoleStats(a.id);
    expect(stats.backend.successRate).toBe(1);
    expect(stats.backend.completed).toBe(3);
    expect(sqlite.getCardFailedRunCount('no-such-card')).toBe(0);
  });
});

describe('usage sync parsing (M5 真实额度)', () => {
  it('parses ccusage daily --json (object wrapper, period field, agent=all row)', () => {
    const today = new Date().toLocaleDateString('sv');
    const payload = JSON.stringify({
      daily: [
        { period: '2026-11-10', agent: 'all', totalTokens: 111, totalCost: 0.5 },
        { period: today, agent: 'all', totalTokens: 45000, totalCost: 1.25 },
        { period: today, agent: 'hermes', totalTokens: 999, totalCost: 0.1 },
      ],
      totals: { totalTokens: 999999, totalCost: 9 },
    });
    const r = usageSync.parseCcusageDaily(payload);
    expect(r).toBeTruthy();
    expect(r!.tokens).toBe(45000); // agent=all row, not the per-agent row
    expect(r!.costUsd).toBeCloseTo(1.25, 3);
  });

  it('returns null on unusable output', () => {
    expect(usageSync.parseCcusageDaily('total tokens: lots')).toBeNull();
    expect(usageSync.parseCcusageDaily('{"daily":[]}')).toBeNull();
  });
});

describe('E8 one-shot machine-switch retry on run failure (M5)', () => {
  it('re-dispatches to another node exactly once, never retries dangerous runs', async () => {
    const dispatched: any[] = [];
    queueMod.boardDispatchQueue.setExecutor(async (task: any) => {
      dispatched.push(task);
      return { runId: `run-retry-${dispatched.length}`, executor: task.executor, nodeId: task.nodeId };
    });

    const a = sqlite.createAgentNode({ id: 'e8-a', name: 'E8A', transport: 'local', executor: 'claude', roles: ['backend'], daily_max_runs: 50 });
    sqlite.createAgentNode({ id: 'e8-b', name: 'E8B', transport: 'local', executor: 'claude', roles: ['backend'], daily_max_runs: 50 });
    const boardId = sqlite.createBoard({ title: 'E8', agent_type: 'claude', working_dir: tmpDir });
    const cardId = sqlite.createCard({ board_id: boardId, title: '断供卡', status: 'in_progress', agent_role: 'backend' });

    const mkRun = (id: string, nodeId: string, safe: boolean) => {
      sqlite.createRun({
        id, agentType: 'claude-developer', targetGoal: 'go', status: 'failed',
        maxTime: 60, maxTokens: 0, maxChats: 0, currentTokens: 0, currentChats: 1,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        card_id: cardId, node_id: nodeId,
      } as any);
      if (!safe) {
        sqlite.createLog({
          id: `d-${Math.random().toString(36).slice(2, 6)}`, runId: id, sender: 'error',
          message: '危险操作标记已拦截', isSafe: false, requiresApproval: false, isApproved: false,
          timestamp: new Date().toISOString(),
        });
      }
    };

    const pipeline = await import('../integrations/pipeline');
    // First failure (safe) → retry dispatched to the OTHER node
    mkRun('run-e8-1', a.id, true);
    await pipeline.settleDispatchedCard(cardId, 'run-e8-1');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].nodeId).toBe('e8-b');
    expect(sqlite.getCard(cardId).agent_summary).toContain('换机重试');

    // Second failure → failedCount = 2 → no more auto retry
    const before = dispatched.length;
    mkRun('run-e8-2', 'e8-b', true);
    await pipeline.settleDispatchedCard(cardId, 'run-e8-2');
    expect(dispatched.length).toBe(before);

    // Dangerous run → never retried even as first failure
    const cardId2 = sqlite.createCard({ board_id: boardId, title: '危险卡', status: 'in_progress', agent_role: 'backend' });
    sqlite.createRun({
      id: 'run-e8-d', agentType: 'claude-developer', targetGoal: 'go', status: 'failed',
      maxTime: 60, maxTokens: 0, maxChats: 0, currentTokens: 0, currentChats: 1,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      card_id: cardId2, node_id: a.id,
    } as any);
    sqlite.createLog({
      id: 'd-x', runId: 'run-e8-d', sender: 'error', message: '危险操作标记已拦截',
      isSafe: false, requiresApproval: false, isApproved: false, timestamp: new Date().toISOString(),
    });
    await pipeline.settleDispatchedCard(cardId2, 'run-e8-d');
    expect(dispatched.length).toBe(before);
  });

  it('never machine-switch-retries credential/config failures (401/token)', async () => {
    const pipeline = await import('../integrations/pipeline');
    const dispatched: any[] = [];
    queueMod.boardDispatchQueue.setExecutor(async (task: any) => {
      dispatched.push(task);
      return { runId: `run-cred-${dispatched.length}`, executor: task.executor, nodeId: task.nodeId };
    });

    const a = sqlite.createAgentNode({ id: 'cred-a', name: 'CredA', transport: 'local', executor: 'claude', roles: ['backend'], daily_max_runs: 50 });
    sqlite.createAgentNode({ id: 'cred-b', name: 'CredB', transport: 'local', executor: 'claude', roles: ['backend'], daily_max_runs: 50 });
    const boardId = sqlite.createBoard({ title: 'Cred', agent_type: 'claude', working_dir: tmpDir });
    const cardId = sqlite.createCard({ board_id: boardId, title: '凭据过期卡', status: 'in_progress', agent_role: 'backend' });

    sqlite.createRun({
      id: 'run-cred-1', agentType: 'claude-developer', targetGoal: 'go', status: 'failed',
      maxTime: 60, maxTokens: 0, maxChats: 0, currentTokens: 0, currentChats: 1,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      card_id: cardId, node_id: a.id,
    } as any);
    sqlite.createLog({
      id: 'cred-log', runId: 'run-cred-1', sender: 'error',
      message: 'Failed to authenticate. API Error: 401 invalid access token or token expired',
      isSafe: true, requiresApproval: false, isApproved: true, timestamp: new Date().toISOString(),
    });

    await pipeline.settleDispatchedCard(cardId, 'run-cred-1');
    // 换机重试无意义（同凭据体系）——不应派发，应升级人工
    expect(dispatched).toHaveLength(0);
    expect(sqlite.getCard(cardId).agent_summary).not.toContain('换机重试');
  });
});

describe('probe db state (temp)', () => {
  it('shows db file and table presence', () => {
    console.log('PROBE_DBFILE', sqlite.db.name);
    console.log('PROBE_TABLE', JSON.stringify(sqlite.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='node_role_stats'").get()));
    console.log('PROBE_RUNCOLS', sqlite.db.prepare('PRAGMA table_info(runs)').all().map((r: any) => r.name).join(','));
    try {
      sqlite.recordAgentNodeRoleStats('px', 'backend', true, 1, 1);
      console.log('PROBE_ROLE_OK');
    } catch (e: any) {
      console.log('PROBE_ROLE_ERR', e.message);
    }
    try {
      sqlite.createRun({ id: 'probe-run', agentType: 'claude-developer', targetGoal: 'x', status: 'failed', maxTime: 1, maxTokens: 0, maxChats: 0, currentTokens: 0, currentChats: 0, card_id: 'c', node_id: 'n' } as any);
      console.log('PROBE_RUN_OK');
    } catch (e: any) {
      console.log('PROBE_RUN_ERR', e.message);
    }
  });
});
