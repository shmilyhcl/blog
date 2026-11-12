import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { buildTargetGoal } from './boardDispatch';

const llmState = vi.hoisted(() => ({
  respond: '{}',
}));

const dispatchCalls = vi.hoisted(() => ({
  items: [] as Array<{ boardId: string; cardId: string; executor: string; nodeId?: string }>,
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
let fleet: typeof import('./agentFleetService');
let pipeline: typeof import('../integrations/pipeline');
let queueMod: typeof import('./boardDispatchQueue');
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'fleet.db');
  sqlite = await import('../db/sqlite');
  fleet = await import('./agentFleetService');
  queueMod = await import('./boardDispatchQueue');
  pipeline = await import('../integrations/pipeline');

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
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

beforeEach(() => {
  dispatchCalls.items = [];
  // Clear existing nodes and re-seed clean nodes for each test
  for (const n of sqlite.listAgentNodes()) {
    sqlite.deleteAgentNode(n.id);
  }
});

describe('Super-Agent Fleet Quota Gate & Smart Role Router', () => {
  it('enforces daily_max_runs, daily_max_tokens, and daily_max_cost_usd quotas', () => {
    const node = sqlite.createAgentNode({
      id: 'node-quota-test',
      name: 'Quota Test Node',
      transport: 'local',
      executor: 'claude',
      roles: ['backend'],
      daily_max_runs: 5,
      daily_max_tokens: 10000,
      daily_max_cost_usd: 2.0,
    });

    const initialCheck = fleet.checkNodeQuota(node);
    expect(initialCheck.allowed).toBe(true);
    expect(initialCheck.usageRatio).toBe(0);

    // Record usage up to 4 runs and $1.00
    sqlite.recordAgentNodeUsage(node.id, { runs: 4, tokens: 5000, costUsd: 1.0 });
    const midNode = sqlite.getAgentNode(node.id);
    const midCheck = fleet.checkNodeQuota(midNode);
    expect(midCheck.allowed).toBe(true);
    expect(midCheck.usageRatio).toBeCloseTo(0.8, 2); // 4 runs used out of 5 = 80%

    // Exceed daily_max_runs (5/5)
    sqlite.recordAgentNodeUsage(node.id, { runs: 1 });
    const exhaustedNode = sqlite.getAgentNode(node.id);
    expect(exhaustedNode.status).toBe('quota_exhausted');
    const exhaustedCheck = fleet.checkNodeQuota(exhaustedNode);
    expect(exhaustedCheck.allowed).toBe(false);
    expect(exhaustedCheck.reason).toContain('今日调用次数已达上限');

    // Reset daily quota restores node to online
    const resetNode = sqlite.resetAgentNodeDailyQuota(node.id);
    expect(resetNode.status).toBe('online');
    expect(resetNode.used_runs_today).toBe(0);
    expect(fleet.checkNodeQuota(resetNode).allowed).toBe(true);
  });

  it('routes cards by role specialization and automatically fails over when preferred node hits daily quota', () => {
    const feNode = sqlite.createAgentNode({
      id: 'fe-mac',
      name: 'MacBook FE (Claude)',
      transport: 'local',
      executor: 'claude',
      roles: ['frontend'],
      daily_max_runs: 2,
      max_concurrency: 2,
    });
    const beNode = sqlite.createAgentNode({
      id: 'be-ssh-server',
      name: 'Remote DevBox BE (Codex SSH)',
      transport: 'ssh',
      host: '192.168.1.50',
      ssh_user: 'dev',
      executor: 'codex',
      roles: ['backend', 'qa', 'deploy'],
      daily_max_runs: 10,
      max_concurrency: 3,
    });
    const backupGeneralNode = sqlite.createAgentNode({
      id: 'general-backup',
      name: 'Local Backup General',
      transport: 'local',
      executor: 'claude',
      roles: ['general', 'frontend'],
      daily_max_runs: 20,
      max_concurrency: 2,
    });

    // 1. Frontend card selects fe-mac (highest role match + full quota)
    const feSelection = fleet.selectBestNodeForCard(
      { title: '重构 React 登录组件与 Tailwind 样式', agent_role: 'frontend' },
      null
    );
    expect(feSelection.node?.id).toBe(feNode.id);

    // 2. Backend card selects be-ssh-server
    const beSelection = fleet.selectBestNodeForCard(
      { title: '实现 SQLite 接口与鉴权中间件', agent_role: 'backend' },
      null
    );
    expect(beSelection.node?.id).toBe(beNode.id);

    // 3. Exhaust fe-mac's daily quota (2/2 runs) and request fe-mac as preferredNodeId
    sqlite.recordAgentNodeUsage(feNode.id, { runs: 2 });
    const failoverSelection = fleet.selectBestNodeForCard(
      { title: '修复前端弹窗动画', agent_role: 'frontend', assigned_node_id: feNode.id },
      feNode.id
    );
    expect(failoverSelection.node?.id).toBe(backupGeneralNode.id);
    expect(failoverSelection.failoverFrom).toContain('MacBook FE');
  });
});

describe('Cross-machine branch handoff & executor registry (M1/M2)', () => {
  it('checks out the SSH branch at its remote tip so the next machine receives prior commits', () => {
    const node = sqlite.createAgentNode({
      id: 'ssh-handoff',
      name: 'SSH Handoff Node',
      transport: 'ssh',
      host: 'dev@10.0.0.9',
      remote_working_dir: '/srv/app',
      executor: 'claude',
      roles: ['deploy'],
    });
    const built = fleet.buildNodeExecutionCommand(node, undefined, { gitBranch: 'feat/x-be' });
    expect(built.command).toBe('ssh');
    const script = built.argv[built.argv.length - 1];
    // Remote tip first, fresh branch as fallback — this is the M1 bug fix.
    expect(script).toContain('git checkout -B "feat/x-be" "origin/feat/x-be"');
    expect(script).toContain('git checkout -B "feat/x-be" 2>/dev/null');
  });

  it('resolves one-shot CLI flags from the unified executor registry (discovery catalog)', () => {
    const gemini = sqlite.createAgentNode({
      id: 'gemini-local',
      name: 'Gemini Local',
      transport: 'local',
      executor: 'gemini',
      roles: ['general'],
    });
    const built = fleet.buildNodeExecutionCommand(gemini, '/tmp');
    expect(built.command).toBe('gemini');
    expect(built.argv).toEqual(['-p']);
  });

  it('carries the hard commit+push protocol in the dispatch target goal', () => {
    const goal = buildTargetGoal({ title: '实现接口', description: null, git_branch: 'feat/x-be' });
    expect(goal).toContain('硬性协议');
    expect(goal).toContain('git push origin feat/x-be');
  });
});

describe('Super-Agent Multi-Role Decomposition & Event-Driven DAG Auto-Advance', () => {
  it('decomposes an Epic card into FE/BE/QA/Deploy DAG sub-cards and auto-advances downstream cards upon completion', async () => {
    sqlite.createAgentNode({
      id: 'node-fe',
      name: 'Frontend Agent',
      transport: 'local',
      executor: 'claude',
      roles: ['frontend'],
      daily_max_runs: 20,
    });
    sqlite.createAgentNode({
      id: 'node-be',
      name: 'Backend Agent',
      transport: 'local',
      executor: 'codex',
      roles: ['backend'],
      daily_max_runs: 20,
    });
    sqlite.createAgentNode({
      id: 'node-qa',
      name: 'QA Integration Agent',
      transport: 'local',
      executor: 'claude',
      roles: ['qa'],
      daily_max_runs: 20,
    });
    sqlite.createAgentNode({
      id: 'node-deploy',
      name: 'SSH Target Deploy Machine',
      transport: 'ssh',
      host: '10.0.0.88',
      ssh_user: 'ubuntu',
      remote_working_dir: '/srv/app',
      executor: 'codex',
      roles: ['deploy'],
      daily_max_runs: 20,
    });

    const boardId = sqlite.createBoard({
      title: 'Super-Agent Test Board',
      agent_type: 'claude',
      working_dir: tmpDir,
    });

    const epicId = sqlite.createCard({
      board_id: boardId,
      title: '实现多机器 Agent 额度监控与自动部署大盘',
      description: '支持前后端并行开发、QA 联调合并以及远程机器自动拉取部署',
      status: 'todo',
    });

    // Mock LLM response for multi-role decomposition
    llmState.respond = JSON.stringify({
      apiContract: 'GET /api/agent-nodes -> { nodes: AgentNode[] }',
      subCards: [
        {
          role: 'backend',
          title: '[后端] 实现 /api/agent-nodes 与额度路由接口',
          description: '完成 SQLite 表与 API 路由',
          todos: ['创建 agent_nodes 表', '实现额度检查'],
          acceptance: ['GET /api/agent-nodes 返回 200'],
          verifyCommand: 'npm test',
          dependsOnRoles: [],
        },
        {
          role: 'frontend',
          title: '[前端] 实现 AgentFleetModal 与节点徽章',
          description: '完成集群配置弹窗与卡片角色徽章',
          todos: ['编写 AgentFleetModal.tsx', '在卡片显示节点与分支'],
          acceptance: ['tsc --noEmit 零错误'],
          verifyCommand: 'npm run lint',
          dependsOnRoles: [],
        },
        {
          role: 'qa',
          title: '[联调测试] 合并前后端分支并执行集成验收',
          description: '合并 feat/*-be 与 feat/*-fe 分支并跑通测试',
          todos: ['合并前后端分支', '运行全量单测'],
          acceptance: ['前后端联调无冲突且测试全绿'],
          verifyCommand: 'npm test',
          dependsOnRoles: ['backend', 'frontend'],
        },
        {
          role: 'deploy',
          title: '[拉取部署] 远程机器拉取最新代码并重启服务',
          description: '在目标服务器 git pull 并重启 PM2',
          todos: ['git pull origin main', 'npm run build && pm2 reload all'],
          acceptance: ['线上健康检查返回 200'],
          verifyCommand: 'curl -fsSL http://127.0.0.1:3000/api/health',
          deployCommand: 'git pull origin main && npm run build',
          dependsOnRoles: ['qa'],
        },
      ],
    });

    // Step 1: Decompose Epic card & auto-dispatch entry cards (FE + BE)
    const decomposed = await pipeline.decomposeCardToSubCards(boardId, epicId, {
      autoDispatchReady: true,
    });

    expect(decomposed.createdCards).toHaveLength(4);
    const beCard = decomposed.createdCards.find(c => c.agent_role === 'backend')!;
    const feCard = decomposed.createdCards.find(c => c.agent_role === 'frontend')!;
    const qaCard = decomposed.createdCards.find(c => c.agent_role === 'qa')!;
    const deployCard = decomposed.createdCards.find(c => c.agent_role === 'deploy')!;

    expect(beCard.assigned_node_id).toBe('node-be');
    expect(feCard.assigned_node_id).toBe('node-fe');
    expect(qaCard.assigned_node_id).toBe('node-qa');
    expect(deployCard.assigned_node_id).toBe('node-deploy');

    // Verify DAG topology wiring
    expect(qaCard.depends_on).toEqual(expect.arrayContaining([beCard.id, feCard.id]));
    expect(deployCard.depends_on).toEqual([qaCard.id]);

    // Only BE and FE (no dependencies) should be auto-dispatched initially
    expect(decomposed.autoDispatchedCardIds).toEqual(expect.arrayContaining([beCard.id, feCard.id]));
    expect(decomposed.autoDispatchedCardIds).not.toContain(qaCard.id);
    expect(decomposed.autoDispatchedCardIds).not.toContain(deployCard.id);

    // Step 2: Backend card completes -> QA is still waiting for Frontend
    dispatchCalls.items = [];
    sqlite.updateCard(beCard.id, { status: 'done', agent_status: 'completed' });
    const afterBe = await pipeline.advanceDependentCards(boardId, beCard.id);
    expect(afterBe.triggeredCardIds).toHaveLength(0);
    expect(afterBe.parentSettled).toBe(false);

    // Step 3: Frontend card completes -> QA card dependencies are all 'done', so QA auto-dispatches!
    sqlite.updateCard(feCard.id, { status: 'done', agent_status: 'completed' });
    const afterFe = await pipeline.advanceDependentCards(boardId, feCard.id);
    expect(afterFe.triggeredCardIds).toEqual([qaCard.id]);
    expect(dispatchCalls.items.map(i => i.cardId)).toContain(qaCard.id);

    // Step 4: QA card completes -> Deploy card auto-dispatches!
    dispatchCalls.items = [];
    sqlite.updateCard(qaCard.id, { status: 'done', agent_status: 'completed' });
    const afterQa = await pipeline.advanceDependentCards(boardId, qaCard.id);
    expect(afterQa.triggeredCardIds).toEqual([deployCard.id]);
    expect(dispatchCalls.items.map(i => i.cardId)).toContain(deployCard.id);

    // Step 5: Deploy card completes -> Parent Epic card automatically settles to 'done'!
    sqlite.updateCard(deployCard.id, { status: 'done', agent_status: 'completed' });
    const afterDeploy = await pipeline.advanceDependentCards(boardId, deployCard.id);
    expect(afterDeploy.parentSettled).toBe(true);

    const settledEpic = sqlite.getCard(epicId);
    expect(settledEpic.status).toBe('done');
    expect(settledEpic.agent_status).toBe('completed');
  });
});
