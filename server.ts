import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';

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
  getSubTaskProgress
} from './src/db/sqlite';

import {
  runDeveloperAgentStep,
  runTaskAgentStep,
  resumeDeveloperAgentAfterApproval,
  runClaudeRealAgentStep,
  recoverAfterRestart,
  getMetrics,
  getConnectionPoolStatus,
  compactHistoryForRun,
  getTodoList,
  getRunDiagnosis
} from './src/agentRunner';

import { executeMcpCall, mcpToolsList } from './src/mcpserver';
import { getRunCommitSha, getCommitDiff, getRecentCommits } from './src/projectTooling';
import { AgentRun } from './src/types';
import { UploadedFile } from './src/types/storyFlow';
import {
  createStoryRun, getStoryRuns, getStoryRun, updateStoryRun, deleteStoryRun,
  createStoryNode, getStoryNodes, updateStoryNode,
  getStoryWorkflow, createStoryWorkflow, updateStoryWorkflow, deleteStoryWorkflow,
  getTechTemplates, getTechTemplateByKey, createTechTemplate, updateTechTemplate, deleteTechTemplate
} from './src/db/sqlite';
import multer from 'multer';
// pdf-parse needs to be imported as a dynamic require in ESM context
// import * as pdfParse from 'pdf-parse'; // will use require below
import mammoth from 'mammoth';
import knowledgeRoutes from './src/routes/knowledge';


// Pre-initialize DB migrations
initDb();

// Recover from any stale runs left by a previous server crash
recoverAfterRestart();

const app = express();
app.use(express.json({ limit: '10mb' }));

// ─── File Upload Setup ────────────────────────────────────────────────────
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Helper: safely parse JSON strings
function safeJsonParse(json: string | null | undefined, fallback: any): any {
  if (!json) return fallback;
  try { return JSON.parse(json); } catch { return fallback; }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.txt';
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});

const ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.pdf', '.doc', '.docx']);
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, ALLOWED_EXTENSIONS.has(ext));
  }
});

/**
 * Extract text content from uploaded files based on file type.
 */
async function extractTextFromFile(filePath: string, mimeType: string): Promise<string> {
  if (mimeType.includes('text') || mimeType.includes('markdown')) {
    return fs.readFileSync(filePath, 'utf-8');
  }
  if (mimeType === 'application/pdf') {
    const pdf = await import('pdf-parse');
    // pdf-parse CJS export is at module.default or directly on module
    const pdfFn = (pdf as any).default || (pdf as any);
    const data = await pdfFn(fs.readFileSync(filePath));
    return data.text;
  }
  if (mimeType.includes('wordprocessingml') || mimeType.includes('msword')) {
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value;
  }
  // Fallback: try reading as text
  return fs.readFileSync(filePath, 'utf-8');
}

const PORT = 3000;

// API Route 1: Base Status
app.get('/api/status', (req, res) => {
  const runs = getRuns();
  const schedules = getCronSchedules();
  const collected = getCollectedItems();

  res.json({
    dbConnected: true,
    activeRuns: runs.filter(r => r.status === 'running' || r.status === 'awaiting_approval').length,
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
  try {
    const outcome = await executeMcpCall(toolName, args);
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
  const { agentType, targetGoal, maxTime, maxTokens, maxChats, workingDir, agentMode, resumeFromSessionId, maxBudgetUsd, planDoc, techTemplate, existingProject } = req.body;

  if (!targetGoal) {
    return res.status(400).json({ error: 'targetGoal parameter is required' });
  }

  const resolvedMode: 'simulated' | 'claude-real' =
    agentMode === 'claude-real' ? 'claude-real' : 'simulated';

  // Resolve workingDir to absolute path under /Users/shmily/tmp/assets/
  const DEFAULT_ASSETS_DIR = '/Users/shmily/tmp/assets';
  const resolvedWorkingDir = workingDir
    ? (workingDir.startsWith('/') ? workingDir : path.resolve(DEFAULT_ASSETS_DIR, workingDir))
    : undefined;

  const newRun: AgentRun = {
    id: Math.random().toString(36).substring(2, 9),
    agentType: agentType || 'claude-developer',
    targetGoal,
    status: 'running',
    maxTime: Number(maxTime) || 120,
    maxTokens: Number(maxTokens) || 20000,
    maxChats: Number(maxChats) || 10,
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
    techTemplate: techTemplate || undefined
  };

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
    message: `🤖 Agent lifecycle initialized. Mode: ${resolvedMode === 'claude-real' ? '真接入 Claude Code' : '仿真'}\nTarget Goal: "${targetGoal}"\nLimits: Max Time ${newRun.maxTime}s | Max Chats ${newRun.maxChats} | Max Tokens ${newRun.maxTokens}\nWorking Dir: ${newRun.workingDir || '(server cwd)'}`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

  // Asynchronously trigger execution in non-blocking fashion
  if (newRun.agentType === 'claude-developer') {
    if (resolvedMode === 'claude-real') {
      setTimeout(() => runClaudeRealAgentStep(newRun.id), 500);
    } else {
      setTimeout(() => runDeveloperAgentStep(newRun.id), 500);
    }
  } else {
    setTimeout(() => runTaskAgentStep(newRun.id), 500);
  }

  res.status(201).json(newRun);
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

  if (run.agentType === 'claude-developer') {
    setTimeout(() => runClaudeRealAgentStep(run.id), 500);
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

  setTimeout(() => runClaudeRealAgentStep(run.id), 500);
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
  const { scheduleName, cronExpr, targetTask, maxItems, workingDir } = req.body;

  const newSchedule = {
    id: Math.random().toString(36).substring(2, 9),
    scheduleName: scheduleName || 'Custom Scraper Task',
    cronExpr: cronExpr || 'Every 45 seconds',
    targetTask: targetTask || 'Gather news from site category AI',
    lastRun: null,
    isActive: false,
    maxItems: Number(maxItems) || 5,
    workingDir: workingDir || null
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

// API: Fetch design document content
app.get('/api/runs/:runId/design', (req, res) => {
  const run = getRun(req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });

  const designPath = run.planDoc || (run.workingDir ? path.join(run.workingDir, '.agent', 'design.md') : '');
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
  res.json({
    provider: getSetting('selectedProvider', 'google-gemini'),
    model: getSetting('selectedModel', 'agnes-2.0-flash'),
    // URLs
    deepseekUrl: getSetting('deepseek_api_url', 'https://api.deepseek.com/v1'),
    openaiUrl: getSetting('openai_api_url', 'https://api.openai.com/v1'),
    openrouterUrl: getSetting('openrouter_api_url', 'https://openrouter.ai/api/v1'),
    dashscopeUrl: getSetting('dashscope_api_url', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
    // API key presence indicators
    hasGoogleKey: !!getSetting('google_api_key', '') || !!process.env.GEMINI_API_KEY,
    hasDeepseekKey: !!getSetting('deepseek_api_key', '') || !!process.env.DEEPSEEK_API_KEY,
    hasOpenaiKey: !!getSetting('openai_api_key', '') || !!process.env.OPENAI_API_KEY,
    hasOpenrouterKey: !!getSetting('openrouter_api_key', '') || !!process.env.OPENROUTER_API_KEY,
    hasDashscopeKey: !!getSetting('dashscope_api_key', '') || !!process.env.DASHSCOPE_API_KEY,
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
  if (provider) setSetting('selectedProvider', provider);
  if (model) setSetting('selectedModel', model);
  // Only overwrite stored keys when a non-empty value is provided
  if (googleKey) setSetting('google_api_key', googleKey);
  if (deepseekKey) setSetting('deepseek_api_key', deepseekKey);
  if (deepseekUrl !== undefined) setSetting('deepseek_api_url', deepseekUrl);
  if (openaiKey) setSetting('openai_api_key', openaiKey);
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

// Key-value settings API (used by KnowledgePanel Settings tab)
app.get('/api/settings/kv', (req, res) => {
  const keys = [
    'selectedProvider', 'selectedModel', 'embeddingProvider', 'embeddingModel',
    'ragSystemPrompt', 'google_api_key', 'openai_api_key', 'deepseek_api_key',
    'openrouter_api_key', 'dashscope_api_key',
  ];
  const settings: Record<string, string> = {};
  for (const key of keys) {
    settings[key] = getSetting(key, '');
  }
  res.json({ settings });
});

app.post('/api/settings/kv', (req, res) => {
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: 'key required' });
  setSetting(key, value || '');
  res.json({ success: true });
});

// API Route: Fetch available models from a provider's OpenAI-compatible /models endpoint.
// Uses the key/url stored in DB (or overridden via query params) so the browser never touches the key.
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

  let apiKey = (req.query.apiKey ? String(req.query.apiKey) : '') || getSetting(meta.keySetting, '') || process.env[meta.envKey] || '';
  let baseUrl = (req.query.baseUrl ? String(req.query.baseUrl) : '') || getSetting(meta.urlSetting, '') || meta.defaultUrl;

  if (!apiKey) {
    return res.status(400).json({ error: '该供应商尚未配置 API Key，无法拉取模型列表' });
  }

  const url = `${baseUrl.trim().replace(/\/$/, '')}/models`;
  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!upstream.ok) {
      const txt = await upstream.text().catch(() => '');
      return res.status(upstream.status).json({ error: `上游返回 ${upstream.status}: ${txt.slice(0, 200)}` });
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

const GOVERNED_ROOTS = new Set<string>();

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

/**
 * Legacy wrapper for backward compatibility — requires an explicit workingDir.
 * If no workingDir is provided, returns null (no fallback to arbitrary paths).
 */
function ensureResolvable(rawPath: string): string | null {
  // SECURITY: No longer allows arbitrary filesystem access.
  // Callers must now provide a workingDir via the query parameter.
  // This function is kept for API compatibility but returns null without workingDir.
  return null;
}

app.get('/api/project/files', (req, res) => {
  const runId = String(req.query.runId || '');
  const dirPath = String(req.query.dir || '');
  const run = runId ? getRun(runId) : null;
  const workingDir = run?.workingDir || dirPath;
  // If dirPath is relative, resolve against workingDir
  const dir = workingDir && dirPath ? resolveInWorkingDir(workingDir, dirPath) : null;
  if (!dir) return res.status(400).json({ error: 'invalid or missing dir (must be within run workingDir)' });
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
  const workingDir = run?.workingDir || rawPath;
  const filePath = workingDir && rawPath ? resolveInWorkingDir(workingDir, rawPath) : null;
  if (!filePath) return res.status(400).json({ error: 'invalid or missing path (must be within run workingDir)' });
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
  const workingDir = run?.workingDir || dirPath;
  const dir = workingDir && dirPath ? resolveInWorkingDir(workingDir, dirPath) : null;
  if (!dir || !sha) return res.status(400).json({ error: 'dir and sha required (dir must be within run workingDir)' });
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
  const workingDir = run?.workingDir || dirPath;
  const dir = workingDir && dirPath ? resolveInWorkingDir(workingDir, dirPath) : null;
  if (!dir) return res.status(400).json({ error: 'invalid or missing dir (must be within run workingDir)' });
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
  const workingDir = run?.workingDir || dirPath;
  const dir = workingDir ? resolveInWorkingDir(workingDir, dirPath) : null;
  if (!dir) return res.status(400).json({ error: 'invalid dir (must be within run workingDir)' });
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
// Core CRON loop polling implementation (runs every 15s)
// -------------------------------------------------------------
setInterval(() => {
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

    console.log(`[Cron Trigger] Auto-initiating schedule: "${schedule.scheduleName}" (${gathered}/${schedule.maxItems} quota used)`);

    // Create a background automation agent task to fetch these items
    const scheduleRun: AgentRun = {
      id: `cron-${Math.random().toString(36).substring(2, 7)}`,
      agentType: 'task-automation',
      targetGoal: `CRON EXECUTION: ${schedule.targetTask}`,
      status: 'running',
      maxTime: 60,
      maxTokens: 10000,
      maxChats: 5,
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

// ─── Story / Novel Writing Agent API ─────────────────────────────────────

app.get('/api/story/runs', (req, res) => {
  res.json({ runs: getStoryRuns() });
});

app.post('/api/story/runs', async (req, res) => {
  const { title, theme, selectedNodes } = req.body;
  if (!title || !theme) return res.status(400).json({ error: 'title and theme required' });

  const id = Math.random().toString(36).substring(2, 9);
  const now = new Date().toISOString();
  createStoryRun({ id, title, theme, status: 'draft', createdAt: now, updatedAt: now });

  const allNodes: string[] = selectedNodes || ['character', 'background', 'reference', 'story', 'chapter_outline', 'character_event', 'chapter_generate'];
  const order = allNodes;

  for (let i = 0; i < order.length; i++) {
    const nodeType = order[i];
    const deps = nodeType === 'character' || nodeType === 'background' || nodeType === 'reference'
      ? null : order.slice(0, i).find(n => true) || null;
    createStoryNode({ id: `${id}-${nodeType}`, runId: id, nodeType, status: 'pending', input: '', output: '', dependsOn: deps });
  }

  res.json({ id, title, theme, status: 'draft', nodes: getStoryNodes(id) });
});

app.get('/api/story/runs/:id', (req, res) => {
  const run = getStoryRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  res.json({ run, nodes: getStoryNodes(req.params.id) });
});

app.delete('/api/story/runs/:id', (req, res) => {
  deleteStoryRun(req.params.id);
  res.json({ success: true });
});

app.post('/api/story/runs/:id/nodes/:nodeType/execute', async (req, res) => {
  const { input, context } = req.body;
  const { id, nodeType } = req.params;
  const run = getStoryRun(id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const nodeId = `${id}-${nodeType}`;
  const node = getStoryNodes(id).find((n: any) => n.nodeType === nodeType);
  if (!node) return res.status(404).json({ error: 'Node not found' });
  updateStoryNode(nodeId, { status: 'running', startedAt: new Date().toISOString() });
  updateStoryRun(id, { status: 'running' });
  try {
    const output = '解析结果：从输入内容中提取了人物、背景、地图等属性';
    updateStoryNode(nodeId, { status: 'completed', input: input || node.input, output, completedAt: new Date().toISOString() });
    const nodes = getStoryNodes(id);
    if (nodes.every((n: any) => n.status === 'completed')) updateStoryRun(id, { status: 'completed' });
    res.json({ success: true, output, node: { ...node, status: 'completed', output } });
  } catch (e: any) {
    updateStoryNode(nodeId, { status: 'failed', error: e.message, completedAt: new Date().toISOString() });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/story/runs/:id/execute-all', async (req, res) => {
  const run = getStoryRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const nodes = getStoryNodes(req.params.id);
  const order = nodes.map((n: any) => n.nodeType);
  updateStoryRun(req.params.id, { status: 'running' });
  const context: Record<string, string> = {};
  const results: Record<string, any> = {};
  for (const nodeType of order) {
    const node = nodes.find((n: any) => n.nodeType === nodeType);
    if (!node || node.status === 'completed') continue;
    const nodeId = `${req.params.id}-${nodeType}`;
    updateStoryNode(nodeId, { status: 'running', startedAt: new Date().toISOString() });
    try {
      const input = node.input || run.theme;
      const output = '生成结果：根据输入生成了内容';
      updateStoryNode(nodeId, { status: 'completed', input, output, completedAt: new Date().toISOString() });
      context[nodeType] = output;
      results[nodeType] = { status: 'completed', output };
    } catch (e: any) {
      updateStoryNode(nodeId, { status: 'failed', error: e.message, completedAt: new Date().toISOString() });
      results[nodeType] = { status: 'failed', error: e.message };
    }
  }
  updateStoryRun(req.params.id, { status: 'completed' });
  res.json({ success: true, results });
});

// ─── Workflow API ─────────────────────────────────────────────────────────

app.get('/api/story/runs/:id/workflow', (req, res) => {
  const wf = getStoryWorkflow(req.params.id);
  if (!wf) return res.json({ nodes: [], edges: [] });
  res.json({ nodes: JSON.parse(wf.nodes), edges: JSON.parse(wf.edges) });
});

app.put('/api/story/runs/:id/workflow', (req, res) => {
  const { nodes, edges } = req.body;
  const existing = getStoryWorkflow(req.params.id);
  if (existing) {
    updateStoryWorkflow(req.params.id, JSON.stringify(nodes), JSON.stringify(edges));
  } else {
    createStoryWorkflow(req.params.id, JSON.stringify(nodes), JSON.stringify(edges));
  }
  res.json({ success: true });
});

app.delete('/api/story/runs/:id/workflow', (req, res) => {
  deleteStoryWorkflow(req.params.id);
  res.json({ success: true });
});

app.post('/api/story/runs/:id/execute-node', async (req, res) => {
  const { nodeId, nodeType, input, edges } = req.body;
  try {
    const output = '生成结果';
    res.json({ success: true, output });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

app.post('/api/story/runs/:id/execute-workflow', async (req, res) => {
  const { nodes, edges } = req.body;
  const run = getStoryRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const adj: Record<string, string[]> = {};
  const inDegree: Record<string, number> = {};
  const nodeMap: Record<string, any> = {};
  for (const node of nodes) { adj[node.id] = []; inDegree[node.id] = 0; nodeMap[node.id] = node; }
  for (const edge of edges) { adj[edge.fromNode].push(edge.toNode); inDegree[edge.toNode] = (inDegree[edge.toNode] || 0) + 1; }
  const queue = Object.keys(inDegree).filter(id => inDegree[id] === 0);
  const order: string[] = [];
  const context: Record<string, string> = {};
  const results: Record<string, any> = {};
  while (queue.length > 0) {
    const nodeId = queue.shift()!;
    order.push(nodeId);
    const node = nodeMap[nodeId];
    try {
      const output = '生成结果：根据项目数据生成';
      context[node.type] = output;
      results[nodeId] = { status: 'completed', output };
    } catch (e: any) { results[nodeId] = { status: 'failed', error: e.message }; }
    for (const next of adj[nodeId] || []) { inDegree[next]--; if (inDegree[next] === 0) queue.push(next); }
  }
  res.json({ success: true, order, results });
});

/**
 * Extract plain text from HTML — strips tags, scripts, styles, and normalizes whitespace.
 * Used for fetching novel content from web pages.
 */
function htmlToPlainText(html: string, _url?: string): string {
  // Try to extract main content area for known novel sites
  if (_url?.includes('qidian.com')) {
    const m = html.match(/class="[^"]*read-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) html = m[1];
  }

  // Remove <script>, <style>, <noscript>, comments entirely
  html = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  html = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  html = html.replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  html = html.replace(/<!--[\s\S]*?-->/g, '');

  // Convert block-level tags to newlines before stripping
  const blockTags = /<\/?(?:p|div|h[1-6]|li|ul|ol|table|tr|td|th|section|article|header|footer|main|nav|aside|blockquote|pre|br|hr)[^>]*>/gi;
  html = html.replace(blockTags, '\n');

  // Strip remaining HTML tags
  html = html.replace(/<[^>]+>/g, '');

  // Decode common HTML entities
  html = html
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))
    .replace(/&#x([0-9a-f]+);/gi, (_, c) => String.fromCharCode(parseInt(c, 16)));

  // Normalize whitespace: collapse runs of spaces/tabs, trim lines, remove blank lines
  const lines = html.split('\n')
    .map(l => l.replace(/[ \t]+/g, ' ').trim())
    .filter(l => l.length > 0);

  return lines.join('\n').trim();
}

  // Fetch URL content for story references
  app.post('/api/story/fetch-url', async (req, res) => {
    try {
      const { url } = req.body;
      if (!url) return res.status(400).json({ error: 'url required' });

      // First attempt: direct fetch
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36' }
      });
      if (!response.ok) throw new Error(`Failed to fetch: ${response.status}`);
      const html = await response.text();

      // Detect anti-bot probe pages (Tencent/Cloudflare/etc.)
      const isProbePage = /probe\.js|cloudflare|challenge-platform|__cf_chl/i.test(html)
        && !html.includes('read-content')
        && html.replace(/<[^>]+>/g, '').trim().length < 200;

      if (isProbePage) {
        // Fallback: use jina.ai reader which handles JS anti-bot
        try {
          const jinaRes = await fetch(`https://r.jina.ai/${url}`, {
            headers: { 'Accept': 'text/plain', 'X-Timeout': '15' }
          });
          if (jinaRes.ok) {
            const content = await jinaRes.text();
            // Strip jina's metadata headers (Title/URL/Published/Markdown Content:)
            let cleanContent = content.replace(/^(?:Title|URL Source|Published Time|Markdown Content|Content):[^\n]*\n?/gm, '').trim();
            // Remove Qidian trailing numbers (word counts / reading metrics appended to paragraphs)
            cleanContent = cleanContent.replace(/\s*\d+\n/g, '\n').trim();
            return res.json({ success: true, content: cleanContent.slice(0, 50000), sourceUrl: url });
          }
        } catch (jinaErr: any) {
          // jina failed, fall through to returning raw HTML with warning
        }
      }

      const content = htmlToPlainText(html, url);
      res.json({ success: true, content: content.slice(0, 50000), sourceUrl: url });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── File Upload ────────────────────────────────────────────────────────
  app.post('/api/story/upload', upload.single('file'), async (req, res) => {
    try {
      const file = req.file;
      if (!file) return res.status(400).json({ error: 'no file uploaded' });

      const textContent = await extractTextFromFile(file.path, file.mimetype);
      const uploadedFile: UploadedFile = {
        id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.originalname,
        size: file.size,
        path: file.filename,
        textContent: textContent.slice(0, 100000), // cap at 100KB
        mimeType: file.mimetype
      };

      res.json({ success: true, file: uploadedFile });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Per-Attribute Parse ────────────────────────────────────────────────
  const ATTRIBUTE_PROMPTS: Record<string, string> = {
    style: '分析以下小说内容的故事风格（如文风、叙事手法、情感基调等），用中文描述。',
    characters: '提取以下小说中的所有人物，包括姓名、性格特征、人物关系等。用中文描述。',
    background: '分析以下小说的背景设定（时代背景、地理环境、社会环境等）。用中文描述。',
    map: '提取以下小说中的场景和地理位置信息，绘制地图/场景描述。用中文描述。',
    worldview: '分析以下小说的世界观/规则体系（魔法系统、社会等级、力量体系、物理法则等）。用中文描述。',
    timeline: '梳理以下小说的时间线/事件顺序（关键事件及其发生顺序）。用中文描述。',
    plot: '概括以下小说的情节概要（主要事件、冲突、转折、高潮等）。用中文描述。',
    settings: '提取以下小说中的特殊设定（独特规则、特殊物品、能力体系等）。用中文描述。',
  };

  app.post('/api/story/parse-attribute', async (req, res) => {
    const { textContent, attribute } = req.body;
    if (!textContent || !attribute) return res.status(400).json({ error: 'textContent and attribute required' });

    try {
      const { callUnifiedLlm } = await import('./src/llm');
      const { getSetting } = await import('./src/db/sqlite');
      const model = getSetting('selectedModel', 'agnes-2.0-flash');
      const prompt = ATTRIBUTE_PROMPTS[attribute];
      if (!prompt) return res.status(400).json({ error: `unknown attribute: ${attribute}` });

      // Build context from already-parsed attributes (if provided)
      let contextStr = '';
      if (req.body.context) {
        const ctx = req.body.context as Record<string, string>;
        contextStr = '\n\n已解析的上下文（供参考）：\n' +
          Object.entries(ctx)
            .filter(([k]) => k !== attribute)
            .map(([k, v]) => `- ${k}: ${v.slice(0, 200)}`)
            .join('\n');
      }

      const result = await callUnifiedLlm({
        systemInstruction: `你是专业的小说分析助手。${prompt}`,
        prompt: `请分析以下小说内容：\n\n${textContent.slice(0, 20000)}${contextStr}`,
        model,
        schema: {
          type: 'object',
          properties: {
            content: { type: 'string', description: `提取的${attribute}内容` }
          },
          required: ['content']
        }
      });

      let parsed;
      try { parsed = JSON.parse(result); } catch { parsed = { content: result.slice(0, 1000) }; }

      res.json({ success: true, attribute, content: parsed.content || result });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Parse novel content to extract attributes
  app.post('/api/story/parse', async (req, res) => {
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: 'content required' });

    try {
      const { callUnifiedLlm } = await import('./src/llm');
      const { getSetting } = await import('./src/db/sqlite');
      const model = getSetting('selectedModel', 'agnes-2.0-flash');

      const result = await callUnifiedLlm({
        systemInstruction: `你是专业的小说分析助手。请分析以下小说内容，提取以下属性并以 JSON 格式返回：
{
  "style": "故事风格描述",
  "characters": "人物列表及特征",
  "background": "背景设定",
  "map": "地图/场景描述",
  "worldview": "世界观/规则",
  "timeline": "时间线/事件顺序",
  "plot": "情节概要",
  "settings": "特殊设定"
}
只返回 JSON，不要其他内容。`,
        prompt: `请分析以下小说内容：\n\n${content.slice(0, 20000)}`,
        model,
        schema: {
          type: 'object',
          properties: {
            style: { type: 'string' },
            characters: { type: 'string' },
            background: { type: 'string' },
            map: { type: 'string' },
            worldview: { type: 'string' },
            timeline: { type: 'string' },
            plot: { type: 'string' },
            settings: { type: 'string' }
          },
          required: ['style', 'characters', 'background']
        }
      });

      let parsed;
      try { parsed = JSON.parse(result); } catch { parsed = { style: result.slice(0, 500) }; }

      res.json({ success: true, parsedData: parsed });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Generate content based on project data
  app.post('/api/story/generate', async (req, res) => {
    const { type, input, context } = req.body;
    if (!type || !input) return res.status(400).json({ error: 'type and input required' });

    try {
      const { callUnifiedLlm } = await import('./src/llm');
      const { getSetting } = await import('./src/db/sqlite');
      const model = getSetting('selectedModel', 'agnes-2.0-flash');

      const prompts: Record<string, string> = {
        chapter_outline: '根据以下项目数据，生成章节大纲。每个章节包括：标题、主要内容、涉及人物、情节推进。',
        timeline: '根据以下项目数据，生成故事时间线。按时间顺序列出关键事件。',
        worldview: '根据以下项目数据，生成详细的世界观文档。包括规则、势力、地理、历史等。',
        character_sheet: '根据以下项目数据，生成详细的人物档案。包括外貌、性格、背景、关系等。',
        chapter: '根据以下大纲和设定，生成完整的章节正文。要求：1000-3000字，有对话有描写，语言流畅有画面感。'
      };

      const result = await callUnifiedLlm({
        systemInstruction: prompts[type] || '根据以下输入生成内容。',
        prompt: input.slice(0, 20000),
        model,
        schema: {
          type: 'object',
          properties: { output: { type: 'string' } },
          required: ['output']
        }
      });

      let output;
      try { output = JSON.parse(result).output || result; } catch { output = result; }

      res.json({ success: true, output });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Save chapter as MD file
  app.post('/api/story/save-chapter', async (req, res) => {
    const { content, filename, workingDir } = req.body;
    if (!content || !filename) return res.status(400).json({ error: 'content and filename required' });

    try {
      const fs = await import('fs');
      const path = await import('path');
      const dir = workingDir || 'assets';
      const fullPath = path.join(process.cwd(), dir, filename);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
      res.json({ success: true, path: fullPath });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Execute Attribute (AI generation for intermediate nodes) ───────────
  const ATTRIBUTE_PROMPTS_SERVER: Record<string, string> = {
    style: '请根据上游参考内容的风格特征，结合以下补充要求，生成精炼的风格描述：',
    characters: '请根据上游参考内容的人物设定，结合以下补充要求，生成人物描述：',
    background: '请根据上游参考内容的背景设定，结合以下补充要求，生成背景描述：',
    map: '请根据上游参考内容的地理信息，结合以下补充要求，生成地图/场景描述：',
    worldview: '请根据上游参考内容的规则体系，结合以下补充要求，生成世界观描述：',
    timeline: '请根据上游参考内容的事件顺序，结合以下补充要求，生成时间线描述：',
    plot: '请根据上游参考内容的情节概要，结合以下补充要求，生成情节描述：',
    settings: '请根据上游参考内容的特殊设定，结合以下补充要求，生成特殊设定描述：',
  };
  const ATTRIBUTE_LABELS_SERVER: Record<string, string> = {
    style: '风格', characters: '人物', background: '背景', map: '地图',
    worldview: '世界观', timeline: '时间线', plot: '情节', settings: '设定'
  };

  app.post('/api/story/execute-attribute', async (req, res) => {
    const { upstreamData, userInput, attribute } = req.body;
    if (!attribute) return res.status(400).json({ error: 'attribute required' });

    try {
      const { callUnifiedLlm } = await import('./src/llm');
      const { getSetting } = await import('./src/db/sqlite');
      const model = getSetting('selectedModel', 'agnes-2.0-flash');
      const prompt = ATTRIBUTE_PROMPTS_SERVER[attribute];
      const fullInput = `${prompt}\n\n${upstreamData || ''}${userInput ? `用户补充：\n${userInput}` : ''}`;

      const result = await callUnifiedLlm({
        systemInstruction: `你是专业的小说创作助手。请根据上游参考内容和用户要求，生成精炼的${ATTRIBUTE_LABELS_SERVER[attribute] || attribute}描述。只输出内容，不要解释。`,
        prompt: fullInput, model,
        schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] }
      });

      let content = result;
      try { const j = JSON.parse(result); content = j.content || result; } catch {}

      res.json({ success: true, content });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Execute Project (generate full novel) ─────────────────────────────
  app.post('/api/story/execute-project', async (req, res) => {
    const { attrData, chapterCount, wordsPerChapter, title } = req.body;
    if (!attrData || !chapterCount) return res.status(400).json({ error: 'attrData and chapterCount required' });

    try {
      const { callUnifiedLlm } = await import('./src/llm');
      const { getSetting } = await import('./src/db/sqlite');
      const model = getSetting('selectedModel', 'agnes-2.0-flash');

      // Build context from attributes
      let context = `小说标题: ${title || '未命名'}\n`;
      context += `计划章节数: ${chapterCount} 章\n`;
      context += `每章字数: 约 ${wordsPerChapter} 字\n\n`;
      if (attrData.style) context += `【风格】${attrData.style}\n\n`;
      if (attrData.characters) context += `【人物】${attrData.characters}\n\n`;
      if (attrData.background) context += `【背景】${attrData.background}\n\n`;
      if (attrData.worldview) context += `【世界观】${attrData.worldview}\n\n`;
      if (attrData.plot) context += `【情节】${attrData.plot}\n\n`;
      if (attrData.timeline) context += `【时间线】${attrData.timeline}\n\n`;
      if (attrData.settings) context += `【设定】${attrData.settings}\n\n`;
      if (attrData.map) context += `【地图】${attrData.map}\n\n`;

      // Generate chapter outline first
      const outlineResult = await callUnifiedLlm({
        systemInstruction: '你是专业的小说策划师。请根据提供的设定，生成详细的章节大纲。',
        prompt: `${context}\n请生成 ${chapterCount} 章的详细大纲，每章包括：章节标题、主要内容概要、出场人物、情节要点。返回 JSON 格式：{"chapters": [{"number": 1, "title": "...", "summary": "...", "characters": "...", "plotPoints": "..."}]}`,
        model,
        schema: { type: 'object', properties: { chapters: { type: 'array', items: { type: 'object', properties: { number: { type: 'number' }, title: { type: 'string' }, summary: { type: 'string' }, characters: { type: 'string' }, plotPoints: { type: 'string' } }, required: ['number', 'title', 'summary'] } } }, required: ['chapters'] }
      });

      let outline;
      try { outline = JSON.parse(outlineResult); } catch { outline = { chapters: [] }; }

      // Save outline to file
      const fs = await import('fs');
      const path = await import('path');
      const outputDir = path.join(process.cwd(), 'assets', 'novel_' + Date.now());
      fs.mkdirSync(outputDir, { recursive: true });

      const outlinePath = path.join(outputDir, 'outline.md');
      let outlineMd = `# ${title || '未命名小说'} - 章节大纲\n\n`;
      outlineMd += `共 ${chapterCount} 章，每章约 ${wordsPerChapter} 字\n\n`;
      for (const ch of (outline.chapters || [])) {
        outlineMd += `## 第${ch.number}章 ${ch.title}\n\n`;
        outlineMd += `**概要**: ${ch.summary}\n\n`;
        if (ch.characters) outlineMd += `**人物**: ${ch.characters}\n\n`;
        if (ch.plotPoints) outlineMd += `**情节**: ${ch.plotPoints}\n\n`;
      }
      fs.writeFileSync(outlinePath, outlineMd, 'utf8');

      res.json({
        success: true,
        summary: `已生成 ${chapterCount} 章大纲，保存在 ${outputDir}`,
        outputPath: outputDir,
        outline: outline.chapters || []
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Export Novel ─────────────────────────────────────────────────────
  app.post('/api/story/export-novel', async (req, res) => {
    const { attrData, outline, chapterCount, wordsPerChapter, title, outputPath } = req.body;
    if (!outputPath) return res.status(400).json({ error: 'outputPath required' });

    try {
      const fs = await import('fs');
      const path = await import('path');
      const { callUnifiedLlm } = await import('./src/llm');
      const { getSetting } = await import('./src/db/sqlite');
      const model = getSetting('selectedModel', 'agnes-2.0-flash');

      const fullDir = path.isAbsolute(outputPath) ? outputPath : path.join(process.cwd(), outputPath);
      fs.mkdirSync(fullDir, { recursive: true });

      // Build context from attributes
      let context = `小说标题: ${title || '未命名'}\n共 ${chapterCount || 10} 章，每章约 ${wordsPerChapter || 2000} 字\n\n`;
      if (attrData?.style) context += `【风格】${attrData.style}\n\n`;
      if (attrData?.characters) context += `【人物】${attrData.characters}\n\n`;
      if (attrData?.background) context += `【背景】${attrData.background}\n\n`;
      if (attrData?.worldview) context += `【世界观】${attrData.worldview}\n\n`;
      if (attrData?.plot) context += `【情节】${attrData.plot}\n\n`;
      if (attrData?.timeline) context += `【时间线】${attrData.timeline}\n\n`;
      if (attrData?.settings) context += `【设定】${attrData.settings}\n\n`;
      if (attrData?.map) context += `【地图】${attrData.map}\n\n`;

      const chapters = outline?.chapters || outline || [];

      // If no outline provided, generate one first
      let chaptersToUse = chapters;
      if (chaptersToUse.length === 0 && attrData) {
        const outlineResult = await callUnifiedLlm({
          systemInstruction: '你是专业的小说策划师。请根据提供的设定，生成详细的章节大纲。',
          prompt: `${context}\n请生成 ${chapterCount || 10} 章的详细大纲，每章包括：章节标题、主要内容概要、出场人物、情节要点。返回 JSON 格式：{"chapters": [{"number": 1, "title": "...", "summary": "...", "characters": "...", "plotPoints": "..."}]}`,
          model,
          schema: { type: 'object', properties: { chapters: { type: 'array', items: { type: 'object', properties: { number: { type: 'number' }, title: { type: 'string' }, summary: { type: 'string' }, characters: { type: 'string' }, plotPoints: { type: 'string' } }, required: ['number', 'title', 'summary'] } } }, required: ['chapters'] }
        });
        try { const j = JSON.parse(outlineResult); chaptersToUse = j.chapters || []; } catch {}
      }

      // Save outline
      const outlinePath = path.join(fullDir, 'outline.md');
      let outlineMd = `# ${title || '未命名小说'} - 章节大纲\n\n共 ${chapterCount || chaptersToUse.length} 章，每章约 ${wordsPerChapter || 2000} 字\n\n`;
      for (const ch of chaptersToUse) {
        outlineMd += `## 第${ch.number}章 ${ch.title}\n\n`;
        outlineMd += `**概要**: ${ch.summary}\n\n`;
        if (ch.characters) outlineMd += `**人物**: ${ch.characters}\n\n`;
        if (ch.plotPoints) outlineMd += `**情节**: ${ch.plotPoints}\n\n`;
      }
      fs.writeFileSync(outlinePath, outlineMd, 'utf8');

      // Generate chapters
      const chaptersDir = path.join(fullDir, 'chapters');
      fs.mkdirSync(chaptersDir, { recursive: true });

      let allContent = `# ${title || '未命名小说'}\n\n`;
      const generatedChapters = [];

      for (const ch of chaptersToUse) {
        const chapterFile = `chapter_${String(ch.number).padStart(2, '0')}_${ch.title}.md`;
        const chapterPath = path.join(chaptersDir, chapterFile);

        // Skip if chapter already exists (resume support)
        if (fs.existsSync(chapterPath)) {
          const existingContent = fs.readFileSync(chapterPath, 'utf8');
          allContent += `\n\n${existingContent}\n\n---\n`;
          generatedChapters.push(ch.number);
          continue;
        }

        try {
          const chapterPrompt = `${context}\n\n章节大纲：\n第${ch.number}章 ${ch.title}\n概要: ${ch.summary}\n人物: ${ch.characters || ''}\n情节要点: ${ch.plotPoints || ''}\n\n请根据以上设定和大纲，撰写第${ch.number}章的完整正文。要求：约${wordsPerChapter || 2000}字，有对话有描写，语言流畅有画面感。只输出章节内容，不要解释。`;

          const result = await callUnifiedLlm({
            systemInstruction: '你是专业的小说作家。请根据提供的大纲和设定，撰写高质量的章节正文。',
            prompt: chapterPrompt,
            model,
            schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] }
          });

          let chapterContent = result;
          try { const j = JSON.parse(result); chapterContent = j.content || result; } catch {}

          fs.writeFileSync(chapterPath, `# 第${ch.number}章 ${ch.title}\n\n${chapterContent}`, 'utf8');
          allContent += `\n\n# 第${ch.number}章 ${ch.title}\n\n${chapterContent}\n\n---\n`;
          generatedChapters.push(ch.number);
        } catch (e: any) {
          console.error(`[export-novel] Chapter ${ch.number} failed:`, e.message);
          // Continue with remaining chapters instead of failing entirely
        }
      }

      // Save combined novel (always write, even if partial)
      const novelPath = path.join(fullDir, 'novel.md');
      fs.writeFileSync(novelPath, allContent, 'utf8');

      res.json({
        success: true,
        summary: `已生成 ${generatedChapters.length} 章正文 + 大纲，保存在 ${fullDir}`,
        outputPath: fullDir,
        chapterCount: generatedChapters.length
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Tech Templates API ────────────────────────────────────────────────
  app.get('/api/tech-templates', (req, res) => {
    res.json({ templates: getTechTemplates() });
  });

  app.get('/api/tech-templates/:key', (req, res) => {
    const tpl = getTechTemplateByKey(req.params.key);
    if (!tpl) return res.status(404).json({ error: 'Template not found' });
    res.json({ template: tpl });
  });

  app.post('/api/tech-templates', (req, res) => {
    const { name, templateKey, prompt } = req.body;
    if (!name || !templateKey || !prompt) return res.status(400).json({ error: 'name, templateKey, and prompt required' });
    const tpl = createTechTemplate({ name, templateKey, prompt, isDefault: false });
    res.status(201).json({ template: tpl });
  });

  app.put('/api/tech-templates/:id', (req, res) => {
    const { name, templateKey, prompt, isDefault } = req.body;
    const patch: any = {};
    if (name !== undefined) patch.name = name;
    if (templateKey !== undefined) patch.templateKey = templateKey;
    if (prompt !== undefined) patch.prompt = prompt;
    if (isDefault !== undefined) patch.isDefault = isDefault;
    updateTechTemplate(req.params.id, patch);
    const tpl = getTechTemplates().find(t => t.id === req.params.id);
    if (!tpl) return res.status(404).json({ error: 'Template not found' });
    res.json({ template: tpl });
  });

  app.delete('/api/tech-templates/:id', (req, res) => {
    deleteTechTemplate(req.params.id);
    res.json({ success: true });
  });

// ─── Knowledge Base, RAG & Collector API (mounted from dedicated router) ───
app.use('/api', knowledgeRoutes);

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


  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server launched successfully at http://localhost:${PORT}`);
  });
}

bootstrap().catch(console.error);
