import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import { parseApiKeys, getKeyPoolStatus, resetProviderCooldowns, callUnifiedLlm, extractJsonFromLlm, selectModelForTask, Type } from './src/llm';
import {
  getConfiguredAuthToken,
  isAuthEnabled,
  isRequestAuthenticated,
  timingSafeEqualStr,
  createSessionToken,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  isHttpsRequest,
  getClientIp,
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginFailures,
} from './src/services/authService';

// Load environmental parameters (.env.local takes precedence over .env)
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import {
  initDb,
  getRuns,
  getRun,
  createRun,
  updateRun,
  getLogs,
  createLog,
  deleteRun,
  getCronSchedules,
  updateCronSchedule,
  addCronSchedule,
  deleteCronSchedule,
  getCollectedItems,
  clearCollectedItems,
  countCollectedSince,
  getSetting,
  setSetting,
  listProjects,
  getProjectMemory,
  getSubTasks,
  addSubTask,
  updateSubTask,
  deleteSubTasksForRun,
  getSubTaskProgress,
  getAgentNode,
  recordAgentNodeUsage,
} from './src/db/sqlite';

import { isRegisteredExecutor } from './src/integrations/agentExecutors';

import {
  runDeveloperAgentStep,
  runTaskAgentStep,
  resumeDeveloperAgentAfterApproval,
  runClaudeRealAgentStep,
  recoverAfterRestart,
  killChildrenForRun,
  getMetrics,
  getConnectionPoolStatus,
  compactHistoryForRun,
  getTodoList,
  getRunDiagnosis
} from './src/agentRunner';

import { executeMcpCall, mcpToolsList } from './src/mcpserver';
import { getRunCommitSha, getCommitDiff, getRecentCommits } from './src/projectTooling';
import { AgentRun } from './src/types';
import { isInternalUrl } from './src/safetyRules';
import storyRoutes from './src/routes/story';
import knowledgeRoutes from './src/routes/knowledge';
import boardRoutes from './src/routes/board';
import integrationRoutes from './src/routes/integrations';
import trendingRoutes from './src/routes/trending';


// Pre-initialize DB migrations
initDb();

// Create the RAG vector tables (sqlite-vec virtual table or JSON fallback) so
// knowledge ingestion works on a fresh database. Non-fatal on failure.
import('./src/rag/vectorStore').then(({ initVectorStore }) => {
  try {
    initVectorStore();
  } catch (err: any) {
    console.warn('[server] initVectorStore failed:', err.message);
  }
}).catch(() => { /* module unavailable — vectorStore lazy init covers it */ });

// Initialize FTS5 index for full-text / hybrid knowledge retrieval
import('./src/rag/retriever').then(({ initFtsIndex }) => {
  try {
    initFtsIndex();
  } catch (err: any) {
    console.warn('[server] initFtsIndex failed:', err.message);
  }
}).catch(() => {});

// Recover from any stale runs left by a previous server crash
recoverAfterRestart();
import('./src/services/watchdogService').then(m => m.startFleetTimers()).catch(() => { /* timers optional */ });

// Re-arm board card dispatch watchers for runs that were mid-flight
import('./src/routes/board').then(({ recoverDispatchWatchers }) => {
  recoverDispatchWatchers();
}).catch(() => { /* board routes unavailable — nothing to recover */ });

// External task-source polling: import due connectors every 30s (manual sync
// is available any time via POST /api/sources/:id/sync).
setInterval(() => {
  import('./src/integrations/taskSources').then(({ pollDueSources }) => pollDueSources())
    .catch((e) => console.warn('[sources] poll failed:', e?.message || e));
}, 30_000).unref?.();

// Feishu / Lark real-time event listener (subscribes to task.task.update_user_access_v2)
import('./src/integrations/larkEventListener').then(({ startLarkEventListener }) => {
  try {
    startLarkEventListener('auto');
  } catch (err: any) {
    console.warn('[server] larkEventListener startup failed:', err?.message || err);
  }
}).catch(() => { /* non-fatal */ });


const app = express();
// Trust first reverse proxy (Cloudflare Tunnel / Nginx / Caddy / frp) for accurate req.ip & req.secure
app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

// Baseline security headers for public-facing deployments
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// Single-user public access auth (powered by ONE config: AUTH_TOKEN in .env.local).
// Browser uses signed HttpOnly cookie (`dao_session`); CLI/webhooks use `Authorization: Bearer <AUTH_TOKEN>`.
const AUTH_TOKEN = getConfiguredAuthToken();

app.get('/api/auth/status', (req, res) => {
  res.json({
    authRequired: isAuthEnabled(),
    authenticated: isRequestAuthenticated(req),
  });
});

app.post('/api/auth/login', (req, res) => {
  const secret = getConfiguredAuthToken();
  if (!secret) {
    return res.json({ ok: true, authRequired: false });
  }
  const ip = getClientIp(req);
  const limit = checkLoginRateLimit(ip);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec || 60));
    return res.status(429).json({
      ok: false,
      error: `失败次数过多，请 ${limit.retryAfterSec} 秒后再试`,
      retryAfterSec: limit.retryAfterSec,
    });
  }
  const password = String(req.body?.password ?? req.body?.token ?? '').trim();
  if (!password || !timingSafeEqualStr(password, secret)) {
    recordLoginFailure(ip);
    const next = checkLoginRateLimit(ip);
    return res.status(401).json({
      ok: false,
      error: next.remaining !== undefined && next.remaining <= 3
        ? `访问密钥错误（还可尝试 ${next.remaining} 次）`
        : '访问密钥错误，请重试',
    });
  }
  resetLoginFailures(ip);
  const ttlDays = req.body?.remember === false ? 1 : 30;
  const { token, maxAgeSec } = createSessionToken(secret, ttlDays);
  res.setHeader('Set-Cookie', buildSessionCookieHeader(token, maxAgeSec, isHttpsRequest(req)));
  return res.json({ ok: true, expiresInDays: ttlDays });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', buildClearSessionCookieHeader(isHttpsRequest(req)));
  return res.json({ ok: true });
});

app.use((req, res, next) => {
  if (!isAuthEnabled()) return next();
  if (!req.path.startsWith('/api') || req.path === '/api/status' || req.path.startsWith('/api/auth/')) {
    return next();
  }
  if (isRequestAuthenticated(req)) return next();
  return res.status(401).json({ error: 'Unauthorized: please sign in', authRequired: true });
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

// API Route 1: Base Status (when auth is enabled & caller is unauthenticated, do not leak operational counts)
app.get('/api/status', (req, res) => {
  const authReq = isAuthEnabled();
  const authed = isRequestAuthenticated(req);
  if (authReq && !authed) {
    return res.json({
      dbConnected: true,
      authRequired: true,
      authenticated: false,
    });
  }

  const runs = getRuns();
  const schedules = getCronSchedules();
  const collected = getCollectedItems();

  res.json({
    dbConnected: true,
    authRequired: authReq,
    authenticated: authed,
    activeRuns: runs.filter(r => r.status === 'running' || r.status === 'awaiting_approval').length,
    // Per-type approval counts so the nav can badge the owning panel
    awaitingClaudeDev: runs.filter(r => r.agentType === 'claude-developer' && r.status === 'awaiting_approval').length,
    awaitingTasker: runs.filter(r => r.agentType === 'task-automation' && r.status === 'awaiting_approval').length,
    totalHistoryCount: runs.length,
    activeSchedulesCount: schedules.filter(s => s.isActive).length,
    totalCollectedArticles: collected.length
  });
});

// API Route 1b: Agent Metrics
app.get('/api/metrics', (req, res) => {
  res.json({
    agent: getMetrics(),
    pool: getConnectionPoolStatus()
  });
});

// API Route 1c: Agent To-Do List
app.get('/api/agent/runs/:id/todo', (req, res) => {
  const todo = getTodoList(req.params.id);
  if (!todo) return res.json({ runId: req.params.id, items: [] });
  res.json(todo);
});

// API Route 1e: Run Diagnosis — human-readable failure analysis
app.get('/api/agent/runs/:id/diagnosis', (req, res) => {
  const diagnosis = getRunDiagnosis(req.params.id);
  if (!diagnosis) return res.json({ runId: req.params.id, hasDiagnosis: false });
  res.json({ ...diagnosis, hasDiagnosis: true });
});

// API Route 1f: Run Diff — file changes summary
app.get('/api/agent/runs/:id/diff', async (req, res) => {
  const run = getRun(req.params.id);
  if (!run || !run.workingDir) return res.json({ runId: req.params.id, hasDiff: false });

  try {
    const { getRunCommitSha, getRecentCommits } = await import('./src/projectTooling');
    const commits = await getRecentCommits(run.workingDir, 20);
    const runCommits = commits.filter(c => c.subject.includes(req.params.id));

    // Get file changes from git
    const { execSync } = await import('child_process');
    const diffStat = execSync(`git diff --stat HEAD~${Math.min(commits.length, 10)} 2>/dev/null || echo ""`, {
      cwd: run.workingDir, encoding: 'utf8', timeout: 5000
    }).trim();

    const fileSummary: Array<{ file: string; additions: number; deletions: number }> = [];
    if (diffStat) {
      for (const line of diffStat.split('\n')) {
        const match = line.match(/(.+?)\s+\|\s+(\d+)\s*([+-]*)/);
        if (match) {
          fileSummary.push({
            file: match[1].trim(),
            additions: (match[3] || '').split('+').length - 1,
            deletions: (match[3] || '').split('-').length - 1
          });
        }
      }
    }

    res.json({
      runId: req.params.id,
      hasDiff: true,
      commits: runCommits.slice(0, 10),
      fileSummary: fileSummary.slice(0, 50),
      totalFiles: fileSummary.length,
      diffStat: diffStat.slice(0, 5000)
    });
  } catch (e: any) {
    res.json({ runId: req.params.id, hasDiff: false, error: e?.message });
  }
});

// API Route 1d: Agent Real-time Status (combined view)
app.get('/api/agent/runs/:id/status', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const logs = getLogs(req.params.id);
  const todo = getTodoList(req.params.id);
  const subTasks = getSubTasks(req.params.id);
  const metrics = getMetrics();

  // Find current active phase from todo
  const activePhase = todo?.items.find(i => i.status === 'in_progress')?.title || '未知';
  const completedPhases = todo?.items.filter(i => i.status === 'done').length || 0;

  // Get latest log entries
  const recentLogs = logs.slice(-10).map(l => ({
    sender: l.sender,
    message: l.message.slice(0, 200),
    timestamp: l.timestamp
  }));

  res.json({
    run: {
      id: run.id, status: run.status, targetGoal: run.targetGoal.slice(0, 100),
      currentChats: run.currentChats, currentTokens: run.currentTokens,
      maxTime: run.maxTime, maxChats: run.maxChats,
      createdAt: run.createdAt, updatedAt: run.updatedAt,
      workingDir: run.workingDir
    },
    todo: todo?.items || [],
    activePhase,
    completedPhases,
    totalPhases: todo?.items.length || 0,
    subTasks: subTasks.map(t => ({ id: t.id, title: t.title, status: t.status })),
    recentLogs,
    metrics: {
      totalApiCalls: metrics.totalApiCalls,
      totalTokens: metrics.totalTokensConsumed,
      totalCostUsd: metrics.totalCostUsd,
      avgRoundDurationMs: (metrics as any).avgRoundDurationMs
    }
  });
});

// API Route 2: MCP tools
app.get('/api/mcp/tools', (req, res) => {
  res.json({ tools: mcpToolsList });
});

app.post('/api/mcp/tools/:name/test', async (req, res) => {
  const toolName = req.params.name;
  // Support both direct args ({command: '...'}) and nested form ({arguments: {command: '...'}})
  const args = req.body.arguments || req.body;
  // Remove 'arguments' key if it was the wrapper to avoid passing it through
  if (req.body.arguments && typeof req.body.arguments === 'object') {
    Object.assign(args, req.body.arguments);
  }
  // Optional workingDir: sandbox base for write_file containment / bash cwd
  const workingDir = typeof args.workingDir === 'string' && args.workingDir ? args.workingDir : undefined;
  try {
    const outcome = await executeMcpCall(toolName, args, workingDir);
    res.json(outcome);
  } catch (error: any) {
    res.status(500).json({ success: false, result: error.message || 'Server error calling MCP' });
  }
});

// API Route 3: Agent runs
app.get('/api/agent/runs', (req, res) => {
  res.json({ runs: getRuns() });
});

app.get('/api/agent/runs/:id', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) {
    return res.status(404).json({ error: 'Agent run not found' });
  }
  const logs = getLogs(req.params.id);

  // Apply optional filters
  let filteredLogs = logs;
  const senderFilter = req.query.sender as string;
  const searchQuery = req.query.q as string;

  if (senderFilter) {
    filteredLogs = filteredLogs.filter(l => l.sender === senderFilter);
  }
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    filteredLogs = filteredLogs.filter(l => l.message.toLowerCase().includes(q));
  }

  res.json({ run, logs: filteredLogs, total: logs.length, filtered: filteredLogs.length });
});

// API Route 3b: Log Search — full-text search with pagination
app.get('/api/agent/runs/:id/logs', (req, res) => {
  const logs = getLogs(req.params.id);
  const { q, sender, limit = 50, offset = 0 } = req.query;

  let filtered = logs;
  if (sender) filtered = filtered.filter(l => l.sender === sender);
  if (q) {
    const terms = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    filtered = filtered.filter(l => terms.some(t => l.message.toLowerCase().includes(t)));
  }

  const total = filtered.length;
  const pagedLogs = filtered.slice(Number(offset), Number(offset) + Number(limit));

  res.json({
    logs: pagedLogs, total, limit: Number(limit), offset: Number(offset),
    // Sender breakdown for filtering UI
    senders: [...new Set(logs.map(l => l.sender))].sort()
  });
});

app.post('/api/agent/runs', (req, res) => {
  const { agentType, targetGoal, maxTime, maxTokens, maxChats, workingDir, agentMode, resumeFromSessionId, maxBudgetUsd, planDoc, techTemplate, existingProject, executor, nodeId, gitBranch, deployCommand, cardId } = req.body;

  if (!targetGoal) {
    return res.status(400).json({ error: 'targetGoal parameter is required' });
  }

  const resolvedMode: 'simulated' | 'claude-real' =
    agentMode === 'claude-real' ? 'claude-real' : 'simulated';

  // Resolve a relative workingDir against the assets root: ASSETS_DIR env
  // var if set, otherwise ./agent-projects next to the repo (gitignored).
  const DEFAULT_ASSETS_DIR = process.env.ASSETS_DIR
    ? path.resolve(process.env.ASSETS_DIR)
    : path.resolve(process.cwd(), 'agent-projects');
  const resolvedWorkingDir = workingDir
    ? (workingDir.startsWith('/') ? workingDir : path.resolve(DEFAULT_ASSETS_DIR, workingDir))
    : undefined;

  const targetNode = typeof nodeId === 'string' && nodeId ? getAgentNode(nodeId) : undefined;

  // Executor: which local agent CLI runs this task. 'claude' (default) uses
  // the deep supervised pipeline; codex/pi (and custom executors registered
  // via the `custom_agent_executors` setting) go through the generic adapter.
  const effectiveExecutorInput = targetNode?.executor || executor || 'claude';
  const resolvedExecutor = isRegisteredExecutor(String(effectiveExecutorInput)) ? effectiveExecutorInput : 'claude';

  const newRun: AgentRun & { node_id?: string | null } = {
    id: Math.random().toString(36).substring(2, 9),
    agentType: agentType || 'claude-developer',
    targetGoal,
    status: 'running',
    maxTime: Number(maxTime) || 1800,
    maxTokens: Number(maxTokens) || 2_000_000,
    maxChats: Number(maxChats) || 30,
    currentTokens: 0,
    currentChats: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    workingDir: resolvedWorkingDir,
    agentMode: resolvedMode,
    claudeSessionId: (resolvedMode === 'claude-real' && typeof resumeFromSessionId === 'string' && resumeFromSessionId)
      ? resumeFromSessionId
      : null,
    maxBudgetUsd: typeof maxBudgetUsd === 'number' && maxBudgetUsd > 0 ? maxBudgetUsd : 5,
    planDoc: planDoc || undefined,
    techTemplate: techTemplate || undefined,
    node_id: targetNode ? targetNode.id : null,
    card_id: typeof cardId === 'string' && cardId ? cardId : null,
  };
  newRun.executor = resolvedExecutor;

  // Store existingProject flag for the agent to know if it should analyze existing code
  if (existingProject) {
    (newRun as any).existingProject = true;
  }

  createRun(newRun);

  // Seed the very first initialization message log
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId: newRun.id,
    sender: 'system',
    message: `🤖 Agent lifecycle initialized. Mode: ${resolvedMode === 'claude-real' ? '真接入 Claude Code' : '仿真'}${targetNode ? ` | 节点: ${targetNode.name} (${targetNode.transport.toUpperCase()})` : ''}\nTarget Goal: "${targetGoal}"\nLimits: Max Time ${newRun.maxTime}s | Max Chats ${newRun.maxChats} | Max Tokens ${newRun.maxTokens}\nWorking Dir: ${newRun.workingDir || '(server cwd)'}`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

  // Asynchronously trigger execution in non-blocking fashion.
  // If a remote SSH node or custom-command local node was selected, execute via agentFleetService;
  // otherwise use standard local pipelines and record quota usage on the node.
  if (targetNode && (targetNode.transport === 'ssh' || targetNode.command_override)) {
    import('./src/services/agentFleetService').then(({ runAgentNodeStep }) => {
      setTimeout(() => runAgentNodeStep(newRun.id, targetNode.id, { gitBranch, deployCommand }), 300);
    }).catch(() => {
      updateRun({ id: newRun.id, status: 'failed' });
    });
  } else {
    if (targetNode) {
      // Count the run start toward the local node's daily run quota; tokens,
      // cost, and completed/failed outcome are recorded when the run settles.
      try { recordAgentNodeUsage(targetNode.id, { runs: 1 }); } catch {}
    }
    if (newRun.agentType === 'claude-developer') {
      if (resolvedExecutor !== 'claude') {
        import('./src/integrations/agentExecutors').then(({ runGenericAgentStep }) => {
          setTimeout(() => runGenericAgentStep(newRun.id), 500);
        }).catch(() => {
          updateRun({ id: newRun.id, status: 'failed' });
        });
      } else if (resolvedMode === 'claude-real') {
        setTimeout(() => runClaudeRealAgentStep(newRun.id), 500);
      } else {
        setTimeout(() => runDeveloperAgentStep(newRun.id), 500);
      }
    } else {
      setTimeout(() => runTaskAgentStep(newRun.id), 500);
    }
  }

  res.status(201).json(newRun);
});

const approvalSummaryCache = new Map<string, any>();

/**
 * AI-generated human-readable approval preview (powered by AgnesAI / active review model).
 * Summarizes WHAT the agent wants to do, WHY approval was triggered, impact scope, risk level,
 * and concrete recommendation so humans never approve blindly.
 */
app.get('/api/agent/runs/:id/approval-summary', async (req, res) => {
  const runId = req.params.id;
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const run = getRun(runId);
  if (!run) {
    return res.status(404).json({ ok: false, error: 'Run not found' });
  }

  const logs = getLogs(runId);
  const pendingLog = [...logs].reverse().find(l => l.requiresApproval && !l.isApproved)
    || [...logs].reverse().find(l => l.sender === 'agent_auth' || l.sender === 'error')
    || logs[logs.length - 1];

  const cacheKey = `${runId}:${pendingLog?.id || 'none'}`;
  if (!forceRefresh && approvalSummaryCache.has(cacheKey)) {
    return res.json({ ok: true, cached: true, summary: approvalSummaryCache.get(cacheKey) });
  }

  const recentLogs = logs.slice(-8).map(l => `[${l.sender}] ${String(l.message || '').slice(0, 600)}`).join('\n---\n');
  const rawDetail = String(pendingLog?.message || '未捕获到具体拦截日志，请查看完整运行日志。');
  const modelUsed = selectModelForTask('review');

  const fallbackSummary = {
    title: '智能体请求执行受保护的敏感操作',
    what_it_will_do: rawDetail.slice(0, 300),
    why_needs_approval: '该操作命中安全门禁（如写入/覆盖项目文件、修改配置或执行终端命令），需要人工确认。',
    impact_scope: `目标工作目录：${run.workingDir || '(默认目录)'}`,
    risk_level: 'medium' as const,
    recommendation: 'caution' as const,
    recommendation_reason: '请核对下方原始拦截详情，确认符合当前任务目标后再放行。',
    raw_detail: rawDetail,
    modelUsed,
  };

  try {
    const prompt = `你是研发安全审批助手。当前研发 Agent 触发了人工审批拦截（状态: ${run.status}），请用清晰、简洁的大白话中文为人类审批者生成一份「审批前预览摘要」，让人一眼看懂：
1. 智能体接下来具体要干什么（操作对象、具体文件或命令）
2. 为什么触发了人工审批（命中的风险点或安全规则）
3. 放行后会造成什么影响（是否可逆、会影响哪些文件或服务）
4. 给出你的专业建议（approve 建议放行 / caution 建议核对细节后放行 / reject 建议阻断）

【任务目标】
${String(run.targetGoal || '').slice(0, 600)}

【工作目录】
${run.workingDir || '(默认)'}

【触发审批的关键拦截日志】
${rawDetail.slice(0, 1500)}

【最近执行上下文】
${recentLogs.slice(0, 2500)}

只输出严格 JSON：`;

    const raw = await callUnifiedLlm({
      systemInstruction: '你是严谨务实的研发安全审批摘要助手。用极易懂的中文说清操作内容、拦截原因、影响范围与放行建议，避免空话与堆砌日志。',
      prompt,
      model: modelUsed,
      schema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          what_it_will_do: { type: Type.STRING },
          why_needs_approval: { type: Type.STRING },
          impact_scope: { type: Type.STRING },
          risk_level: { type: Type.STRING },
          recommendation: { type: Type.STRING },
          recommendation_reason: { type: Type.STRING },
        },
        required: ['title', 'what_it_will_do', 'why_needs_approval', 'impact_scope', 'risk_level', 'recommendation', 'recommendation_reason'],
      },
    });

    const parsed = extractJsonFromLlm(raw, {}, 'approvalSummary');
    const summary = {
      title: String(parsed.title || fallbackSummary.title),
      what_it_will_do: String(parsed.what_it_will_do || fallbackSummary.what_it_will_do),
      why_needs_approval: String(parsed.why_needs_approval || fallbackSummary.why_needs_approval),
      impact_scope: String(parsed.impact_scope || fallbackSummary.impact_scope),
      risk_level: ['low', 'medium', 'high'].includes(String(parsed.risk_level).toLowerCase())
        ? String(parsed.risk_level).toLowerCase()
        : 'medium',
      recommendation: ['approve', 'caution', 'reject'].includes(String(parsed.recommendation).toLowerCase())
        ? String(parsed.recommendation).toLowerCase()
        : 'caution',
      recommendation_reason: String(parsed.recommendation_reason || fallbackSummary.recommendation_reason),
      raw_detail: rawDetail,
      modelUsed,
    };

    approvalSummaryCache.set(cacheKey, summary);
    // Keep cache bounded
    if (approvalSummaryCache.size > 100) {
      const firstKey = approvalSummaryCache.keys().next().value;
      if (firstKey) approvalSummaryCache.delete(firstKey);
    }
    return res.json({ ok: true, cached: false, summary });
  } catch (e: any) {
    return res.json({ ok: true, cached: false, fallback: true, summary: fallbackSummary });
  }
});

app.post('/api/agent/runs/:id/action', async (req, res) => {
  const { isApproved, feedback } = req.body;
  const runId = req.params.id;

  const run = getRun(runId);
  if (!run || run.status !== 'awaiting_approval') {
    return res.status(400).json({ error: 'Run is not awaiting user authorization action' });
  }

  if (run.agentMode === 'claude-real') {
    // Claude-real path: in-flight tool was already killed; user just decides whether to resume the loop.
    const fb = (feedback || '').trim();
    if (isApproved) {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'user',
        message: fb ? `✔️ 用户放行并附引导: "${fb}"` : `✔️ 用户放行: AGENT 将重启 Claude 子进程继续推进目标。`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });
      updateRun({ id: runId, status: 'running' });
      setTimeout(() => runClaudeRealAgentStep(runId), 500);
    } else {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'user',
        message: fb ? `❌ 用户阻断: "${fb}"` : `❌ 用户阻断: 终止本次 Claude Code 执行。`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });
      // Mark run as failed
      updateRun({ id: runId, status: 'failed' });
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'result',
        message: 'Halted by user from awaiting_approval (claude-real mode).',
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });
    }
  } else {
    // Legacy simulated path: resume the simulated worker
    resumeDeveloperAgentAfterApproval(runId, !!isApproved, feedback);
  }

  res.json({ success: true, message: isApproved ? 'Approved. Resuming...' : 'Rejected. Halted.' });
});

app.delete('/api/agent/runs/:id', (req, res) => {
  // Kill any live claude subprocesses owned by this run first — otherwise
  // they keep running as orphans after the DB row is gone.
  try { killChildrenForRun(req.params.id); } catch { /* best effort */ }
  deleteRun(req.params.id);
  res.json({ success: true });
});

// Resume an interrupted run
app.post('/api/agent/runs/:id/resume', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  if (!['interrupted', 'failed', 'completed', 'awaiting_requirements_confirm', 'awaiting_approval', 'awaiting_design_review', 'awaiting_feature_confirm'].includes(run.status)) {
    return res.status(400).json({ error: `Cannot resume run with status "${run.status}". Only interrupted, failed, or completed runs can be resumed.` });
  }

  // Handle supplement requirement if provided
  const { supplement, resetMetrics = true, maxTokens, maxTime, maxChats, maxBudgetUsd } = req.body; // ✅ 默认重置计量，支持覆盖配置

  // Allow config override on resume (UI changed settings, apply to existing run)
  if (maxTokens || maxTime || maxChats || maxBudgetUsd !== undefined) {
    updateRun({
      id: run.id,
      ...(maxTokens && { maxTokens: Number(maxTokens) }),
      ...(maxTime && { maxTime: Number(maxTime) }),
      ...(maxChats && { maxChats: Number(maxChats) }),
      ...(maxBudgetUsd !== undefined && { maxBudgetUsd: Number(maxBudgetUsd) }),
    });
  }

  // Determine if this is a "fresh" resume (awaiting_* states) vs a "continue" resume (interrupted/failed)
  const isFreshResume = ['awaiting_requirements_confirm', 'awaiting_approval', 'awaiting_design_review'].includes(run.status);
  const shouldResetMetrics = isFreshResume ? resetMetrics !== false : false; // Only reset for fresh resumes

  if (supplement && supplement.trim()) {
    // Add supplement as a log entry, don't modify targetGoal
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId: run.id,
      sender: 'user',
      message: `📋 补充需求: ${supplement.trim()}`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    // ✅ 更新状态 + 重置计时器 + 按需重置计量
    const updateData: any = {
      id: run.id,
      status: 'running',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (shouldResetMetrics) {
      updateData.currentChats = 0;
      updateData.currentTokens = 0;
    }

    updateRun(updateData);

    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId: run.id,
      sender: 'system',
      message: `🔄 基于补充需求继续执行。Agent 将处理新的需求。${shouldResetMetrics ? '计量已重置' : '从中断点继续，计量不重置'}。`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });
  } else {
    // Normal resume without supplement
    const updateData: any = {
      id: run.id,
      status: 'running',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (shouldResetMetrics) {
      updateData.currentChats = 0;
      updateData.currentTokens = 0;
    }

    updateRun(updateData);
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId: run.id,
      sender: 'system',
      message: `▶️ 用户手动恢复执行。从中断点继续，${shouldResetMetrics ? '计量已重置' : '保留已有进度'}。`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });
  }

  // Resume with the executor that owns this run — match BOTH agentType and
  // agentMode. Dispatching a simulated run into the claude-real step would
  // hijack it into spawning a real claude CLI subprocess.
  if (run.agentType === 'claude-developer') {
    const resumeStep = run.agentMode === 'claude-real' ? runClaudeRealAgentStep : runDeveloperAgentStep;
    setTimeout(() => resumeStep(run.id), 500);
  } else {
    setTimeout(() => runTaskAgentStep(run.id), 500);
  }

  res.json({ success: true, message: 'Run resumed. Agent is resuming execution.' });
});

// Compact run history (similar to Claude Code's /compact)
app.post('/api/agent/runs/:id/compact', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  if (run.status !== 'running') {
    return res.status(400).json({ error: `Can only compact running runs (current status: "${run.status}")` });
  }

  const keepLast = Math.min(30, Math.max(5, Number(req.body.keepLast) || 15));
  compactHistoryForRun(run.id, keepLast);

  res.json({ success: true, message: `Context compacted. Kept last ${keepLast} log entries.` });
});

// Purge old logs globally (across all runs)
app.post('/api/logs/purge', (req, res) => {
  const { olderThanDays, runId } = req.body || {};
  const { db } = require('./src/db/sqlite');

  try {
    let deleted = 0;
    if (runId) {
      // Delete all logs for a specific run
      const result = db.prepare('DELETE FROM logs WHERE runId = ?').run(runId);
      deleted = result.changes;
    } else if (olderThanDays) {
      // Delete logs older than N days across all runs
      const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString();
      const result = db.prepare('DELETE FROM logs WHERE timestamp < ?').run(cutoff);
      deleted = result.changes;
    } else {
      return res.status(400).json({ error: 'Provide olderThanDays (number) or runId (string)' });
    }

    // Vacuum to reclaim space
    db.prepare('VACUUM').run();

    res.json({ success: true, deleted, message: `Purged ${deleted} log entries${olderThanDays ? ` older than ${olderThanDays} days` : runId ? ` for run ${runId}` : ''}` });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Confirm requirements analysis (proceed to design phase)
app.post('/api/agent/runs/:id/requirements-confirm', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  if (run.status !== 'awaiting_requirements_confirm') {
    return res.status(400).json({ error: 'Run is not awaiting requirements confirmation' });
  }

  updateRun({ id: run.id, status: 'running' });
  // Persist the confirmation: the resuming step re-enters with status
  // 'running' (its resume-by-status blocks were unreachable), so this flag
  // is what tells the agent requirements are settled and injects planDoc.
  setSetting(`reqConfirmed_${run.id}`, new Date().toISOString());
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId: run.id,
    sender: 'system',
    message: `📋 需求确认通过，进入架构设计阶段。`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

  // Resume with the executor that owns this run — dispatching a
  // task-automation run into the claude-real step left it stalled forever,
  // and a simulated developer run into claude-real hijacked its mode.
  let resumeStep: (id: string) => any;
  if (run.agentType === 'task-automation') {
    resumeStep = runTaskAgentStep;
  } else {
    resumeStep = run.agentMode === 'claude-real' ? runClaudeRealAgentStep : runDeveloperAgentStep;
  }
  setTimeout(() => resumeStep(run.id), 500);
  res.json({ success: true, message: 'Requirements confirmed. Agent is proceeding to design phase.' });
});

// Approve design review
app.post('/api/agent/runs/:id/design-approve', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  if (run.status !== 'awaiting_design_review') {
    return res.status(400).json({ error: 'Run is not awaiting design review' });
  }

  updateRun({ id: run.id, status: 'running' });
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId: run.id,
    sender: 'system',
    message: `✅ 设计审核通过，继续执行编码阶段。`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

  setTimeout(() => runClaudeRealAgentStep(run.id), 500);
  res.json({ success: true, message: 'Design approved. Continuing to coding phase.' });
});

// SSE endpoint for real-time progress streaming
app.get('/api/agent/runs/:id/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  let lastLogCount = 0;
  const runId = req.params.id;

  const sendEvent = () => {
    const logs = getLogs(runId);
    if (logs.length > lastLogCount) {
      const newLogs = logs.slice(lastLogCount);
      res.write(`data: ${JSON.stringify({ type: 'logs', logs: newLogs })}\n\n`);
      lastLogCount = logs.length;
    }

    const run = getRun(runId);
    if (run) {
      res.write(`data: ${JSON.stringify({ type: 'status', run: { status: run.status, currentChats: run.currentChats } })}\n\n`);
    }

    if (run && (run.status === 'completed' || run.status === 'failed')) {
      res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
      res.end();
      return;
    }
  };

  sendEvent();
  const interval = setInterval(sendEvent, 2000);
  req.on('close', () => clearInterval(interval));
});

// API Route 4: Cron triggers
app.get('/api/cron/schedules', (req, res) => {
  res.json({ schedules: getCronSchedules() });
});

app.post('/api/cron/schedules', (req, res) => {
  const { scheduleName, cronExpr, targetTask, maxItems, workingDir, board_id, card_id } = req.body;

  const newSchedule = {
    id: Math.random().toString(36).substring(2, 9),
    scheduleName: scheduleName || 'Custom Scraper Task',
    cronExpr: cronExpr || 'Every 45 seconds',
    targetTask: targetTask || 'Gather news from site category AI',
    lastRun: null,
    isActive: false,
    maxItems: Number(maxItems) || 5,
    workingDir: workingDir || null,
    board_id: board_id || null,
    card_id: card_id || null,
  };

  addCronSchedule(newSchedule);
  res.status(201).json(newSchedule);
});

app.post('/api/cron/schedules/:id/toggle', (req, res) => {
  const id = req.params.id;
  const schedules = getCronSchedules();
  const schedule = schedules.find(s => s.id === id);

  if (!schedule) {
    return res.status(404).json({ error: 'Cron Schedule not found' });
  }

  schedule.isActive = !schedule.isActive;
  // When activating, (re)start the quota window so the schedule gathers up to maxItems
  // fresh items before auto-deactivating. When deactivating, clear the window.
  schedule.quotaSince = schedule.isActive ? new Date().toISOString() : null;
  updateCronSchedule(schedule);

  res.json({ success: true, schedule });
});

// Predefined cron schedule templates for quick setup
const CRON_TEMPLATES = [
  {
    id: 'template-ai-digest',
    name: 'AI News Digest',
    description: 'Extract 5 latest AI tool developments from Dev.to and write report',
    targetTask: 'Extract 5 latest AI tool developments from Dev.to and write a detailed report to the working directory',
    defaultCronExpr: '*/30 * * * *',
    defaultMaxItems: 10,
    category: 'ai'
  },
  {
    id: 'template-hn-top',
    name: 'Hacker News Top Stories',
    description: 'Gather top 10 AI-related stories from Hacker News every hour',
    targetTask: 'Gather top 10 AI-related stories from Hacker News and write a summary report',
    defaultCronExpr: '0 * * * *',
    defaultMaxItems: 10,
    category: 'hackernews'
  },
  {
    id: 'template-github-trending',
    name: 'GitHub Trending Monitor',
    description: 'Check GitHub trending repos every 2 hours and report',
    targetTask: 'Check GitHub trending repositories and write a report of the top 10 trending projects',
    defaultCronExpr: '0 */2 * * *',
    defaultMaxItems: 15,
    category: 'github-trending'
  },
  {
    id: 'template-tech-briefing',
    name: 'Tech Briefing (Multi-Source)',
    description: 'Aggregate AI news from Dev.to and Hacker News, write combined report',
    targetTask: 'Aggregate the latest AI and LLM developments from multiple sources (Dev.to and Hacker News) and write a combined briefing report',
    defaultCronExpr: '0 9 * * 1-5',
    defaultMaxItems: 20,
    category: 'tech-news'
  }
];

app.get('/api/cron/templates', (req, res) => {
  res.json({ templates: CRON_TEMPLATES });
});

// Acceptance report
app.get('/api/runs/:runId/acceptance-report', (req, res) => {
  const run = getRun(req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });

  const reportPath = run.workingDir ? path.join(run.workingDir, '.agent', 'acceptance-report.md') : '';
  if (!reportPath || !fs.existsSync(reportPath)) {
    return res.json({ report: null, path: null });
  }

  try {
    const content = fs.readFileSync(reportPath, 'utf8');
    res.json({ report: content, path: reportPath });
  } catch (e: any) {
    res.json({ report: null, path: reportPath, error: e.message });
  }
});

// Export acceptance report as downloadable Markdown
app.get('/api/runs/:runId/acceptance-report/export', (req, res) => {
  const run = getRun(req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });

  const reportPath = run.workingDir ? path.join(run.workingDir, '.agent', 'acceptance-report.md') : '';
  if (!reportPath || !fs.existsSync(reportPath)) {
    return res.status(404).json({ error: 'No acceptance report found' });
  }

  try {
    const content = fs.readFileSync(reportPath, 'utf8');
    const filename = `acceptance-report-${req.params.runId}-${new Date().toISOString().slice(0,10)}.md`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'text/markdown');
    res.send(content);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/cron/schedules/from-template', (req, res) => {
  const { templateId, workingDir, cronExpr, maxItems } = req.body;
  const template = CRON_TEMPLATES.find(t => t.id === templateId);

  if (!template) {
    return res.status(404).json({ error: 'Template not found' });
  }

  const newSchedule = {
    id: Math.random().toString(36).substring(2, 9),
    scheduleName: template.name,
    cronExpr: cronExpr || template.defaultCronExpr,
    targetTask: template.targetTask,
    lastRun: null,
    isActive: false,
    maxItems: Number(maxItems) || template.defaultMaxItems,
    workingDir: workingDir || null
  };

  addCronSchedule(newSchedule);
  res.status(201).json(newSchedule);
});

app.delete('/api/cron/schedules/:id', (req, res) => {
  deleteCronSchedule(req.params.id);
  res.json({ success: true });
});

// API Route 5: Collected scrap items
app.get('/api/collected', (req, res) => {
  res.json({ items: getCollectedItems() });
});

app.post('/api/collected/clear', (req, res) => {
  clearCollectedItems();
  res.json({ success: true });
});

// Export collected items as Markdown report
app.get('/api/collected/export', (req, res) => {
  const { runId, format } = req.query;
  let items = getCollectedItems();

  // Filter by runId if provided
  if (runId) {
    // Since items don't have runId, we filter by recent items
    // In a real implementation, you'd store runId with each item
    items = items.slice(0, 20); // Limit to recent 20
  }

  // Generate Markdown report
  const bySource = items.reduce((acc, item) => {
    const src = item.source || '其他';
    if (!acc[src]) acc[src] = [];
    acc[src].push(item);
    return acc;
  }, {} as Record<string, typeof items>);

  let md = `# 数据采集报告\n\n生成时间: ${new Date().toLocaleString('zh-CN')}\n采集总数: ${items.length} 条\n\n---\n\n`;

  for (const [source, sourceItems] of Object.entries(bySource)) {
    md += `## ${source} (${sourceItems.length} 条)\n\n`;
    for (const item of sourceItems) {
      md += `### ${item.title}\n\n`;
      md += `**来源**: ${item.source}\n`;
      md += `**时间**: ${new Date(item.timestamp).toLocaleString('zh-CN')}\n\n`;
      md += `${item.content}\n\n---\n\n`;
    }
  }

  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="collected-report-${Date.now()}.md"`);
  res.send(md);
});

// API Route 7: Sub-tasks for large project progress tracking
app.get('/api/runs/:runId/subtasks', (req, res) => {
  const tasks = getSubTasks(req.params.runId);
  const progress = getSubTaskProgress(req.params.runId);
  res.json({ tasks, progress });
});

app.post('/api/runs/:runId/subtasks', (req, res) => {
  const newTask = {
    id: Math.random().toString(36).substring(2, 9),
    runId: req.params.runId,
    title: req.body.title || 'Untitled Task',
    description: req.body.description || '',
    status: req.body.status || 'pending',
    dependsOn: req.body.dependsOn || null,
    output: req.body.output || null,
    orderIndex: req.body.orderIndex || 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  addSubTask(newTask);
  res.status(201).json(newTask);
});

app.patch('/api/runs/:runId/subtasks/:taskId', (req, res) => {
  updateSubTask(req.params.taskId, req.body);
  res.json({ success: true });
});

app.delete('/api/runs/:runId/subtasks', (req, res) => {
  deleteSubTasksForRun(req.params.runId);
  res.json({ success: true });
});

app.get('/api/runs/:runId/subtasks/progress', (req, res) => {
  res.json({ progress: getSubTaskProgress(req.params.runId) });
});

// API: Fetch design document content.
// NOTE: run.planDoc holds inline requirements JSON (see Agent1Panel), never a
// file path — the design doc lives at <workingDir>/.agent/design.md only.
app.get('/api/runs/:runId/design', (req, res) => {
  const run = getRun(req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });

  const designPath = run.workingDir ? path.join(run.workingDir, '.agent', 'design.md') : '';
  if (!designPath || !fs.existsSync(designPath)) {
    return res.json({ design: null, path: null });
  }

  try {
    const content = fs.readFileSync(designPath, 'utf8');
    res.json({ design: content, path: designPath });
  } catch (e: any) {
    res.json({ design: null, path: designPath, error: e.message });
  }
});

// API Route 8: System Configuration Settings
app.get('/api/settings', (req, res) => {
  const googleRaw = getSetting('google_api_key', '') || process.env.GEMINI_API_KEY || '';
  const deepseekRaw = getSetting('deepseek_api_key', '') || process.env.DEEPSEEK_API_KEY || '';
  const openaiRaw = getSetting('openai_api_key', '') || process.env.OPENAI_API_KEY || '';
  const openrouterRaw = getSetting('openrouter_api_key', '') || process.env.OPENROUTER_API_KEY || '';
  const dashscopeRaw = getSetting('dashscope_api_key', '') || process.env.DASHSCOPE_API_KEY || '';

  res.json({
    provider: getSetting('selectedProvider', 'google-gemini'),
    model: getSetting('selectedModel', 'agnes-3.0-flash'),
    // URLs
    deepseekUrl: getSetting('deepseek_api_url', 'https://api.deepseek.com/v1'),
    openaiUrl: getSetting('openai_api_url', 'https://api.openai.com/v1'),
    openrouterUrl: getSetting('openrouter_api_url', 'https://openrouter.ai/api/v1'),
    dashscopeUrl: getSetting('dashscope_api_url', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
    // API key presence & multi-key pool stats
    hasGoogleKey: parseApiKeys(googleRaw).length > 0,
    hasDeepseekKey: parseApiKeys(deepseekRaw).length > 0,
    hasOpenaiKey: parseApiKeys(openaiRaw).length > 0,
    hasOpenrouterKey: parseApiKeys(openrouterRaw).length > 0,
    hasDashscopeKey: parseApiKeys(dashscopeRaw).length > 0,
    keyCounts: {
      'google-gemini': parseApiKeys(googleRaw).length,
      'deepseek-api': parseApiKeys(deepseekRaw).length,
      'openai-api': parseApiKeys(openaiRaw).length,
      'openrouter-api': parseApiKeys(openrouterRaw).length,
      'dashscope-api': parseApiKeys(dashscopeRaw).length,
    },
    keyPools: {
      'google-gemini': getKeyPoolStatus('google-gemini', googleRaw),
      'deepseek-api': getKeyPoolStatus('deepseek-api', deepseekRaw),
      'openai-api': getKeyPoolStatus('openai-api', openaiRaw),
      'openrouter-api': getKeyPoolStatus('openrouter-api', openrouterRaw),
      'dashscope-api': getKeyPoolStatus('dashscope-api', dashscopeRaw),
    },
    hasFeishuWebhook: !!getSetting('feishu_webhook_url', ''),
    apiKeyState: process.env.GEMINI_API_KEY ? 'CONFIGURED' : 'UNCONFIGURED',
    // Agent advanced config
    codingModel: getSetting('codingModel', ''),
    reviewModel: getSetting('reviewModel', ''),
    researchModel: getSetting('researchModel', ''),
    maxRetries: getSetting('maxRetries', '2'),
    fallbackProvider: getSetting('fallbackProvider', 'openai-api'),
    // Quality thresholds
    quality: {
      minScore: getSetting('quality_minScore', '70'),
      requireTests: getSetting('quality_requireTests', 'false'),
      minCoverage: getSetting('quality_minCoverage', '0'),
      requireBuild: getSetting('quality_requireBuild', 'true'),
      maxTodos: getSetting('quality_maxTodos', '5'),
      blockCrypto: getSetting('quality_blockCrypto', 'true'),
    }
  });
});

app.post('/api/settings', (req, res) => {
  const { provider, model, googleKey, deepseekKey, deepseekUrl, openaiKey, openaiUrl, openrouterKey, openrouterUrl, dashscopeKey, dashscopeUrl, feishuWebhook,
    // Agent advanced config
    codingModel, reviewModel, researchModel, maxRetries, fallbackProvider
  } = req.body;

  // SSRF guard for external service URLs
  const urlsToCheck = [
    { name: 'deepseekUrl', url: deepseekUrl },
    { name: 'openaiUrl', url: openaiUrl },
    { name: 'openrouterUrl', url: openrouterUrl },
    { name: 'dashscopeUrl', url: dashscopeUrl },
    { name: 'feishuWebhook', url: feishuWebhook },
  ];
  for (const item of urlsToCheck) {
    if (item.url && typeof item.url === 'string') {
      if (!/^https?:\/\//i.test(item.url)) {
        return res.status(400).json({ error: `${item.name} 协议非法（仅允许 http/https）` });
      }
      if (isInternalUrl(item.url)) {
        return res.status(400).json({ error: `禁止将 ${item.name} 设置为内网或回环地址（SSRF 防护）` });
      }
    }
  }

  if (provider) setSetting('selectedProvider', provider);
  if (model) setSetting('selectedModel', model);
  // Only overwrite stored keys when a non-empty value is provided
  if (googleKey) { setSetting('google_api_key', googleKey); resetProviderCooldowns('google-gemini'); }
  if (deepseekKey) { setSetting('deepseek_api_key', deepseekKey); resetProviderCooldowns('deepseek-api'); }
  if (deepseekUrl !== undefined) setSetting('deepseek_api_url', deepseekUrl);
  if (openaiKey) { setSetting('openai_api_key', openaiKey); resetProviderCooldowns('openai-api'); }
  if (openaiUrl !== undefined) setSetting('openai_api_url', openaiUrl);
  // Agent config
  if (codingModel) setSetting('codingModel', codingModel);
  if (reviewModel) setSetting('reviewModel', reviewModel);
  if (researchModel) setSetting('researchModel', researchModel);
  if (maxRetries) setSetting('maxRetries', maxRetries);
  if (fallbackProvider) setSetting('fallbackProvider', fallbackProvider);
  // Quality thresholds
  const { quality } = req.body;
  if (quality) {
    if (quality.minScore !== undefined) setSetting('quality_minScore', String(quality.minScore));
    if (quality.requireTests !== undefined) setSetting('quality_requireTests', String(quality.requireTests));
    if (quality.minCoverage !== undefined) setSetting('quality_minCoverage', String(quality.minCoverage));
    if (quality.requireBuild !== undefined) setSetting('quality_requireBuild', String(quality.requireBuild));
    if (quality.maxTodos !== undefined) setSetting('quality_maxTodos', String(quality.maxTodos));
    if (quality.blockCrypto !== undefined) setSetting('quality_blockCrypto', String(quality.blockCrypto));
  }
  if (openrouterKey) setSetting('openrouter_api_key', openrouterKey);
  if (openrouterUrl !== undefined) setSetting('openrouter_api_url', openrouterUrl);
  if (dashscopeKey) setSetting('dashscope_api_key', dashscopeKey);
  if (dashscopeUrl !== undefined) setSetting('dashscope_api_url', dashscopeUrl);
  if (feishuWebhook) setSetting('feishu_webhook_url', feishuWebhook);
  res.json({ success: true });
});

// Key-value settings API (used by KnowledgePanel Settings tab).
// Secret keys (…_api_key) are masked in responses — the API never returns
// plaintext keys; the UI only needs to know whether one is configured.
const SECRET_KEY_PATTERN = /_api_key$/;
function maskSecret(value: string): string {
  if (!value) return '';
  return value.length > 4 ? `••••${value.slice(-4)}` : '••••';
}

app.get('/api/settings/kv', (req, res) => {
  const keys = [
    'selectedProvider', 'selectedModel', 'embeddingProvider', 'embeddingModel',
    'ragSystemPrompt', 'google_api_key', 'openai_api_key', 'deepseek_api_key',
    'openrouter_api_key', 'dashscope_api_key',
    // Daily digest config (non-secret; read by the trending hub settings panel)
    'trending_digest_enabled', 'trending_digest_time', 'trending_digest_keywords',
    'trending_digest_platforms', 'trending_digest_per_platform',
    'board_digest_enabled', 'board_digest_time',
    // Auto PR after acceptance (non-secret)
    'auto_pr_on_acceptance', 'auto_pr_base_branch',
  ];
  const settings: Record<string, string> = {};
  for (const key of keys) {
    const value = getSetting(key, '');
    settings[key] = SECRET_KEY_PATTERN.test(key) ? maskSecret(value) : value;
  }
  res.json({ settings });
});

app.post('/api/settings/kv', (req, res) => {
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: 'key required' });
  // Never persist a masked placeholder back over a real secret.
  if (SECRET_KEY_PATTERN.test(key) && typeof value === 'string' && value.startsWith('••••')) {
    return res.json({ success: true, skipped: 'masked value ignored' });
  }
  // SSRF guard for URL settings
  if (/(url|webhook)/i.test(key) && typeof value === 'string' && value.trim()) {
    if (!/^https?:\/\//i.test(value)) {
      return res.status(400).json({ error: 'URL 协议非法（仅允许 http/https）' });
    }
    if (isInternalUrl(value)) {
      return res.status(400).json({ error: '禁止设置为内网或回环地址（SSRF 防护）' });
    }
  }
  setSetting(key, value || '');
  res.json({ success: true });
});

// API Route: Fetch available models from a provider's OpenAI-compatible /models endpoint.
// SECURITY: key and base URL always come from stored settings / env — never from
// query params. Allowing client-supplied baseUrl turned this endpoint into an
// SSRF key-exfiltration primitive (server fetches any URL with the stored key).
app.get('/api/provider/models', async (req, res) => {
  const provider = String(req.query.provider || 'openai-api');

  // Provider resolution: key setting name, URL setting name, default URL
  const providerMeta: Record<string, { keySetting: string; urlSetting: string; defaultUrl: string; envKey: string }> = {
    'openai-api':     { keySetting: 'openai_api_key',   urlSetting: 'openai_api_url',   defaultUrl: 'https://api.openai.com/v1',             envKey: 'OPENAI_API_KEY' },
    'deepseek-api':   { keySetting: 'deepseek_api_key', urlSetting: 'deepseek_api_url', defaultUrl: 'https://api.deepseek.com/v1',           envKey: 'DEEPSEEK_API_KEY' },
    'openrouter-api': { keySetting: 'openrouter_api_key', urlSetting: 'openrouter_api_url', defaultUrl: 'https://openrouter.ai/api/v1',       envKey: 'OPENROUTER_API_KEY' },
    'dashscope-api':  { keySetting: 'dashscope_api_key', urlSetting: 'dashscope_api_url', defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', envKey: 'DASHSCOPE_API_KEY' },
  };

  const meta = providerMeta[provider];
  if (!meta) {
    return res.status(400).json({ error: `未知的供应商: ${provider}` });
  }

  const rawApiKey = getSetting(meta.keySetting, '') || process.env[meta.envKey] || '';
  const apiKeys = parseApiKeys(rawApiKey);
  const baseUrl = getSetting(meta.urlSetting, '') || meta.defaultUrl;

  if (apiKeys.length === 0) {
    return res.status(400).json({ error: '该供应商尚未配置 API Key，无法拉取模型列表' });
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    return res.status(400).json({ error: '存储的 Base URL 协议非法（仅允许 http/https）' });
  }
  if (isInternalUrl(baseUrl)) {
    return res.status(400).json({ error: '禁止向内网或回环地址发起请求（SSRF 防护）' });
  }

  const url = `${baseUrl.trim().replace(/\/$/, '')}/models`;
  try {
    let upstream: Response | null = null;
    for (const k of apiKeys) {
      upstream = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${k}` },
        signal: AbortSignal.timeout(15000),
      });
      if (upstream.ok) break;
      if (![401, 403, 429].includes(upstream.status)) break;
    }
    if (!upstream || !upstream.ok) {
      const txt = upstream ? await upstream.text().catch(() => '') : '';
      return res.status(upstream?.status || 500).json({ error: `上游返回 ${upstream?.status || 500}: ${txt.slice(0, 200)}` });
    }
    const data = await upstream.json();
    // OpenAI-compatible shape: { data: [{ id, ... }, ...] }
    const models = Array.isArray(data?.data)
      ? data.data.map((m: any) => ({ id: m.id, name: m.id }))
      : [];
    res.json({ models });
  } catch (e: any) {
    res.status(500).json({ error: e.message || '拉取模型列表失败' });
  }
});

// API Route 7: Filesystem directory browser (read-only)
// Lists subdirectories of a given absolute path so the UI can pick a local working folder.
app.get('/api/fs/dirs', (req, res) => {
  const requested = req.query.dir ? String(req.query.dir) : os.homedir();
  const current = path.resolve(requested);
  try {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    const dirs = entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => ({ name: e.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const parent = path.dirname(current);
    res.json({ current, parent, dirs });
  } catch (e: any) {
    res.status(400).json({ error: e.message || 'Unable to read directory' });
  }
});

// API Route 8: Project file/diff browsing for the delivery panel
// All paths are absolute and verified to exist; no .git internals are exposed.

/**
 * The set of filesystem roots this server is allowed to serve files from:
 * every run's workingDir plus every project with recorded memory. File APIs
 * must never serve paths outside these roots.
 */
function getGovernedRoots(): string[] {
  const roots = new Set<string>();
  for (const r of getRuns()) {
    if (r.workingDir) roots.add(path.resolve(r.workingDir));
  }
  for (const p of listProjects()) {
    if (p?.workingDir) roots.add(path.resolve(p.workingDir));
  }
  return [...roots];
}

function isWithinRoot(resolved: string, root: string): boolean {
  return resolved === root || resolved.startsWith(root + path.sep);
}

/**
 * Resolve a raw absolute path and allow it only when it stays inside a
 * governed root — lexically AND through on-disk symlinks (realpath).
 * Returns null when the path is outside every governed root.
 */
function resolveGovernedPath(rawPath: string): string | null {
  if (!rawPath) return null;
  const resolved = path.resolve(rawPath);
  const roots = getGovernedRoots();
  if (!roots.some(root => isWithinRoot(resolved, root))) return null;
  try {
    const real = fs.realpathSync(resolved);
    const realWithin = roots.some(root => {
      try {
        return isWithinRoot(real, fs.realpathSync(root));
      } catch {
        return false;
      }
    });
    if (!realWithin) return null;
  } catch {
    // Target does not exist (or is unreadable) — callers stat/read next and
    // will surface a proper 4xx/5xx; the lexical check above already held.
  }
  return resolved;
}

/**
 * Resolve a path safely within a given working directory.
 * Prevents directory traversal attacks (e.g., ../../../etc/passwd).
 * Mirrors the safePath function in agentRunner.ts.
 */
function resolveInWorkingDir(workingDir: string, rawPath: string): string | null {
  if (!workingDir || !rawPath) return null;
  const base = path.resolve(workingDir);
  const resolved = path.resolve(base, rawPath);
  // Must stay within the working directory
  if (!resolved.startsWith(base + path.sep) && resolved !== base) {
    console.warn(`[resolveInWorkingDir] Path escapes workingDir: ${rawPath} → ${resolved}`);
    return null;
  }
  if (!fs.existsSync(resolved)) {
    // If path doesn't exist but equals base (i.e., workingDir), still allow it
    if (resolved !== base) return null;
  }
  return resolved;
}

app.get('/api/project/files', (req, res) => {
  const runId = String(req.query.runId || '');
  const dirPath = String(req.query.dir || '');
  const run = runId ? getRun(runId) : null;
  const dir = run?.workingDir
    // With a run: stay inside that run's workingDir.
    ? (dirPath ? resolveInWorkingDir(run.workingDir, dirPath) : path.resolve(run.workingDir))
    // Without a run: only governed project roots are readable.
    : resolveGovernedPath(dirPath);
  if (!dir) return res.status(400).json({ error: 'invalid or missing dir (must be within a governed project root)' });
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = entries
      .filter(e => !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'dist' && e.name !== 'build')
      .map(e => ({ name: e.name, isDirectory: e.isDirectory() }));
    res.json({ dir, files });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/project/file', (req, res) => {
  const runId = String(req.query.runId || '');
  const rawPath = String(req.query.path || '');
  const run = runId ? getRun(runId) : null;
  const filePath = run?.workingDir
    // With a run: stay inside that run's workingDir.
    ? resolveInWorkingDir(run.workingDir, rawPath)
    // Without a run: only governed project roots are readable.
    : resolveGovernedPath(rawPath);
  if (!filePath) return res.status(400).json({ error: 'invalid or missing path (must be within a governed project root)' });
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return res.status(400).json({ error: 'not a file' });
    if (stat.size > 262144) return res.status(413).json({ error: 'file too large (>256KB)' });
    const content = fs.readFileSync(filePath, 'utf8');
    res.json({ path: filePath, content });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/project/diff', async (req, res) => {
  const runId = String(req.query.runId || '');
  const dirPath = String(req.query.dir || '');
  const sha = String(req.query.sha || '');
  const run = runId ? getRun(runId) : null;
  const dir = run?.workingDir
    ? resolveInWorkingDir(run.workingDir, dirPath || '.')
    : resolveGovernedPath(dirPath);
  if (!dir || !sha) return res.status(400).json({ error: 'dir and sha required (dir must be within a governed project root)' });
  try {
    const diff = await getCommitDiff(dir, sha);
    res.json({ sha, diff });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/project/commits', async (req, res) => {
  const runId = String(req.query.runId || '');
  const dirPath = String(req.query.dir || '');
  const run = runId ? getRun(runId) : null;
  const dir = run?.workingDir
    ? resolveInWorkingDir(run.workingDir, dirPath || '.')
    : resolveGovernedPath(dirPath);
  if (!dir) return res.status(400).json({ error: 'invalid or missing dir (must be within a governed project root)' });
  try {
    const limit = Math.min(Number(req.query.limit) || 10, 50);
    const commits = await getRecentCommits(dir, limit);
    res.json({ dir, commits });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/project/run-commit', async (req, res) => {
  const runId = String(req.query.runId || '');
  const dirPath = String(req.query.dir || '');
  if (!dirPath || !runId) return res.status(400).json({ error: 'dir and runId required' });
  const run = getRun(runId);
  const dir = run?.workingDir ? resolveInWorkingDir(run.workingDir, dirPath) : resolveGovernedPath(dirPath);
  if (!dir) return res.status(400).json({ error: 'invalid dir (must be within a governed project root)' });
  try {
    const sha = await getRunCommitSha(dir, runId);
    if (!sha) return res.json({ sha: null, error: 'no commit found for this run' });
    const diff = await getCommitDiff(dir, sha);
    res.json({ sha, diff });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// API Route 8.5: Project-level aggregation — list all projects by workingDir
app.get('/api/projects/list', (req, res) => {
  const projects = listProjects();
  // Enrich with run counts and latest run status
  const allRuns = getRuns();
  const enriched = projects.map(p => {
    const runsForProject = allRuns.filter(r => r.workingDir === p.workingDir);
    return {
      ...p,
      runCount: runsForProject.length,
      latestRun: runsForProject.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0] || null
    };
  });
  res.json({ projects: enriched.sort((a, b) => new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime()) });
});

app.get('/api/projects/:workingDir/detail', (req, res) => {
  const workingDir = decodeURIComponent(req.params.workingDir);
  // Only serve docs for governed project roots (recorded memory or runs).
  if (!resolveGovernedPath(workingDir)) {
    return res.status(403).json({ error: 'workingDir is not a governed project root' });
  }
  const mem = getProjectMemory(workingDir);
  const runs = getRuns().filter(r => r.workingDir === workingDir)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // Check for design doc and acceptance report
  let designDoc: string | null = null;
  let acceptanceReport: string | null = null;
  const designPath = path.join(workingDir, '.agent', 'design.md');
  const reportPath = path.join(workingDir, '.agent', 'acceptance-report.md');
  if (fs.existsSync(designPath)) designDoc = fs.readFileSync(designPath, 'utf8');
  if (fs.existsSync(reportPath)) acceptanceReport = fs.readFileSync(reportPath, 'utf8');

  res.json({
    memory: mem,
    runs,
    designDoc,
    acceptanceReport,
    workingDir
  });
});

// API Route 9: Project memory (cross-session) for the "项目检视" tab.
app.get('/api/projects', async (req, res) => {
  const dir = req.query.dir ? String(req.query.dir) : '';
  if (dir) {
    const mem = getProjectMemory(dir);
    if (!mem) return res.status(404).json({ error: 'project not found' });
    // Best-effort: also attach recent commits + top-level files
    let commits: Array<{ sha: string; author: string; date: string; subject: string }> = [];
    let files: Array<{ name: string; isDirectory: boolean }> = [];
    try { commits = await getRecentCommits(dir, 20); } catch {}
    try {
      if (fs.existsSync(dir)) {
        files = fs.readdirSync(dir, { withFileTypes: true })
          .filter(e => !e.name.startsWith('.') && e.name !== 'node_modules')
          .map(e => ({ name: e.name, isDirectory: e.isDirectory() }));
      }
    } catch {}
    return res.json({ project: mem, commits, files });
  }
  res.json({ projects: listProjects() });
});

// -------------------------------------------------------------
// Core CRON loop polling implementation (runs every 30s)
// -------------------------------------------------------------
// Daily digest tick (trending morning digest + board digest), once a minute.
import { startDailyDigestScheduler } from './src/services/dailyDigestService';
startDailyDigestScheduler();

const cronTimer = setInterval(async () => {
  const schedules = getCronSchedules();
  const activeSchedules = schedules.filter(s => s.isActive);

  for (const schedule of activeSchedules) {
    // Enforce the per-schedule maxItems quota: once the schedule has gathered
    // maxItems items since it was activated, auto-deactivate it and stop triggering.
    const gathered = countCollectedSince(schedule.quotaSince);
    if (gathered >= (schedule.maxItems ?? 5)) {
      console.log(`[Cron Quota] Schedule "${schedule.scheduleName}" reached its ${schedule.maxItems}-item quota (${gathered} collected). Auto-deactivating.`);
      schedule.isActive = false;
      schedule.quotaSince = null;
      updateCronSchedule(schedule);
      continue;
    }

    // If this schedule is bound to a specific Board Card, dispatch the card directly!
    if (schedule.card_id && schedule.board_id) {
      try {
        const { boardDispatchQueue } = await import('./src/services/boardDispatchQueue');
        console.log(`[Cron Trigger] Auto-initiating board card schedule: "${schedule.scheduleName}" for card ${schedule.card_id}`);
        await boardDispatchQueue.enqueueOrDispatch({
          boardId: schedule.board_id,
          cardId: schedule.card_id,
          executor: 'claude',
          workingDir: schedule.workingDir || undefined,
        });
      } catch (err: any) {
        console.warn(`[Cron Card Dispatch Error]: ${err.message}`);
      }
      schedule.lastRun = new Date().toISOString();
      updateCronSchedule(schedule);
      continue;
    }

    // Concurrency guard: the tick (30s) is shorter than a run's maxTime, so a
    // slow run would still be alive when the next tick fires. Skip this tick
    // if the schedule already has a live run.
    const goalPrefix = `CRON EXECUTION: ${schedule.targetTask}`;
    const hasLiveRun = getRuns().some(r =>
      r.agentType === 'task-automation' &&
      r.targetGoal === goalPrefix &&
      (r.status === 'running' || r.status === 'awaiting_approval')
    );
    if (hasLiveRun) {
      console.log(`[Cron Skip] Schedule "${schedule.scheduleName}" already has a live run — skipping this tick.`);
      continue;
    }

    console.log(`[Cron Trigger] Auto-initiating schedule: "${schedule.scheduleName}" (${gathered}/${schedule.maxItems} quota used)`);

    // Create a background automation agent task to fetch these items.
    // Limits sized for REAL token usage (each decision round reports actual
    // prompt+completion tokens, typically 3-5k) — the old 10k cap tripped
    // after a couple of rounds and spammed failure notifications.
    const scheduleRun: AgentRun = {
      id: `cron-${Math.random().toString(36).substring(2, 7)}`,
      agentType: 'task-automation',
      targetGoal: goalPrefix,
      status: 'running',
      maxTime: 300,
      maxTokens: 100_000,
      maxChats: 8,
      currentTokens: 0,
      currentChats: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      workingDir: schedule.workingDir || undefined
    };

    createRun(scheduleRun);

    // Logs initial message
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId: scheduleRun.id,
      sender: 'system',
      message: `🕒 CRON DAEMON TRIGGERED scheduled run for: "${schedule.scheduleName}". Limit set to gather exact ${schedule.maxItems} items.`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    // Run Task Agent
    setTimeout(() => runTaskAgentStep(scheduleRun.id), 200);

    // Save schedule last run log
    schedule.lastRun = new Date().toISOString();
    updateCronSchedule(schedule);
  }
}, 30000); // 30 seconds check intervals to avoid spamming the Gemini key
cronTimer.unref?.();

// ─── Story / Novel Writing Agent API (mounted from dedicated router) ───
app.use(storyRoutes);

// ─── Knowledge Base, RAG & Collector API (mounted from dedicated router) ───
app.use('/api', knowledgeRoutes);
app.use('/api', integrationRoutes);

// ─── Board Workspace API (mounted at /api/boards) ───
app.use('/api/boards', boardRoutes);

// ─── Aggregated Trending TOP Data API (mounted at /api/trending) ───
app.use('/api/trending', trendingRoutes);

// -------------------------------------------------------------
// Vite client-SPA integration handling
// -------------------------------------------------------------
async function bootstrap() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    // Express 5 (path-to-regexp v8)：通配符须用 {*splat} 语法
    app.get('{*splat}', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Global Error Handling Middleware: Prevents raw HTML stack trace leaks
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    const status = typeof err.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
    console.error(`[API Error] ${req.method} ${req.path} (${status}):`, err.message || err);
    if (res.headersSent) {
      return next(err);
    }
    res.status(status).json({
      error: err.message || 'Internal Server Error',
      code: err.code || undefined,
    });
  });

  // Cleanup stale agent temp directories from previous crashed runs
  // Only clean directories matching our specific naming pattern to avoid
  // accidentally deleting other applications' temp files.
  try {
    const { tmpdir } = require('os');
    const tmpBase = tmpdir();
    const entries = fs.readdirSync(tmpBase);
    let cleaned = 0;
    for (const entry of entries) {
      // Our pattern: agent-{runId}-{taskId} — runId is a short alphanumeric string
      // Only clean dirs that match our specific pattern (agent- + alphanumeric chars)
      if (/^agent-[a-z0-9-]+$/.test(entry)) {
        const dirPath = path.join(tmpBase, entry);
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
          cleaned++;
        } catch {
          // Skip directories that can't be removed
        }
      }
    }
    if (cleaned > 0) console.log(`[Startup] Cleaned ${cleaned} stale agent temp directories`);
  } catch {
    // Ignore cleanup errors during startup
  }

  // Detect interrupted runs from previous session
  try {
    const allRuns = getRuns();
    const runningRuns = allRuns.filter(r => r.status === 'running');
    for (const run of runningRuns) {
      updateRun({ id: run.id, status: 'interrupted' });
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId: run.id,
        sender: 'system',
        message: `⚠️ 检测到服务器重启时任务仍在运行，已标记为中断状态。可点击「继续执行」恢复。`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });
    }
    if (runningRuns.length > 0) {
      console.log(`[Startup] Marked ${runningRuns.length} interrupted run(s): ${runningRuns.map(r => r.id).join(', ')}`);
    }
  } catch {
    // Ignore detection errors
  }

  // Note: Feishu webhook URL should be configured via /api/settings or .env
  // No default webhook URL is set — users must configure their own.


  const isLoopbackHost = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';
  if (!isLoopbackHost && !AUTH_TOKEN) {
    if (process.env.ALLOW_INSECURE_BIND !== '1') {
      console.error('\n❌ Refusing to start: HOST=' + HOST + ' binds a network-reachable address while AUTH_TOKEN is not set.');
      console.error('❌ This server exposes command-execution endpoints; running it unauthenticated on the network is not permitted.');
      console.error('❌ Fix: set AUTH_TOKEN, or bind to 127.0.0.1 (default). To accept the risk explicitly, set ALLOW_INSECURE_BIND=1.');
      process.exit(1);
    }
    console.warn('\n⚠️  ==============================================================');
    console.warn(`⚠️  [SECURITY WARNING] Server is listening on ${HOST} without AUTH_TOKEN (ALLOW_INSECURE_BIND=1).`);
    console.warn('⚠️  Remote devices on your local network could access command execution endpoints.');
    console.warn('⚠️  ==============================================================\n');
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`Server launched successfully at http://${HOST}:${PORT}`);
  });

  try {
    const { attachTerminalWebSocket } = await import('./src/services/ptyTerminalService');
    attachTerminalWebSocket(httpServer);
  } catch (err: any) {
    console.warn('[Server] Web PTY terminal attach skipped:', err?.message || err);
  }
}

// Graceful shutdown: Clean up child processes (e.g. dev servers & PTY sessions) on exit signals
const gracefulShutdown = async (signal: string) => {
  console.log(`\n[Server] Received ${signal}, cleaning up background processes...`);
  try {
    const { closeAllPtySessions } = await import('./src/services/ptyTerminalService');
    closeAllPtySessions();
  } catch { /* ignore */ }
  try {
    const { stopAllDevServers } = await import('./src/services/devServerService');
    await stopAllDevServers();
  } catch (err: any) {
    console.warn('[Server] Error while stopping dev servers:', err.message);
  }
  process.exit(0);
};

process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));

bootstrap().catch(console.error);
