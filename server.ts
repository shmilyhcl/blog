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
  compactHistoryForRun
} from './src/agentRunner';

import { executeMcpCall, mcpToolsList } from './src/mcpserver';
import { getRunCommitSha, getCommitDiff, getRecentCommits } from './src/projectTooling';
import { AgentRun } from './src/types';

// Pre-initialize DB migrations
initDb();

// Recover from any stale runs left by a previous server crash
recoverAfterRestart();

const app = express();
app.use(express.json());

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

app.post('/api/agent/runs', (req, res) => {
  const { agentType, targetGoal, maxTime, maxTokens, maxChats, workingDir, agentMode, resumeFromSessionId, maxBudgetUsd, planDoc, techTemplate } = req.body;

  if (!targetGoal) {
    return res.status(400).json({ error: 'targetGoal parameter is required' });
  }

  const resolvedMode: 'simulated' | 'claude-real' =
    agentMode === 'claude-real' ? 'claude-real' : 'simulated';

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
    workingDir: workingDir || undefined,
    agentMode: resolvedMode,
    // Seed claudeSessionId when continuing an existing project so the first round
    // resumes the prior Claude session (--resume <id>) instead of starting fresh.
    claudeSessionId: (resolvedMode === 'claude-real' && typeof resumeFromSessionId === 'string' && resumeFromSessionId)
      ? resumeFromSessionId
      : null,
    maxBudgetUsd: typeof maxBudgetUsd === 'number' && maxBudgetUsd > 0 ? maxBudgetUsd : 5,
    planDoc: planDoc || undefined,
    // Store selected tech template ID (resolved to full prompt via TECH_TEMPLATES)
    techTemplate: techTemplate || undefined
  };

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
  if (run.status !== 'interrupted' && run.status !== 'failed') {
    return res.status(400).json({ error: `Cannot resume run with status "${run.status}". Only interrupted or failed runs can be resumed.` });
  }

  updateRun({ id: run.id, status: 'running' });
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId: run.id,
    sender: 'system',
    message: `▶️ 用户手动恢复执行。从中断点继续完成任务。`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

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

// Tech stack templates — preset technology routes for project creation
const TECH_TEMPLATES = [
  {
    id: 'web-fullstack-react',
    name: 'Web 全栈 (React + Node)',
    description: 'React 前端 + Express 后端 + SQLite/PostgreSQL 数据库',
    techPrompt: `技术路线要求：
- 前端：React + TypeScript + Vite，使用函数组件 + Hooks
- 后端：Node.js + Express + TypeScript
- 数据库：优先 SQLite（轻量项目）或 PostgreSQL（复杂项目）
- 样式：Tailwind CSS
- 前后端通过 REST API 通信，前端放在 frontend/，后端放在 backend/`
  },
  {
    id: 'web-lightweight',
    name: '轻量 Web (Vanilla JS + Express)',
    description: '原生 HTML/CSS/JS 前端 + Express 后端 + SQLite，无构建步骤',
    techPrompt: `技术路线要求：
- 前端：原生 HTML5 + CSS3 + Vanilla JavaScript，无构建步骤，直接浏览器打开
- 后端：Node.js + Express + better-sqlite3（同步 API）
- 样式：纯 CSS，不使用框架
- 前后端分离，前端放在 frontend/，后端放在 backend/`
  },
  {
    id: 'python-fastapi',
    name: 'Python 微服务 (FastAPI)',
    description: 'FastAPI 后端 + 原生前端，适合数据科学和 API 项目',
    techPrompt: `技术路线要求：
- 后端：Python 3.11+ + FastAPI + SQLAlchemy + SQLite/PostgreSQL
- 前端：原生 HTML/CSS/JS 或通过 Jinja2 模板渲染
- 使用 pydantic 做数据验证
- API 遵循 RESTful 规范，自动生成交互式 Swagger 文档`
  },
  {
    id: 'go-htmx',
    name: 'Go + HTMX',
    description: 'Go 后端 + HTMX 前端，服务端渲染，极简架构',
    techPrompt: `技术路线要求：
- 后端：Go 1.21+ + 标准库 net/http + Gorilla Mux（或 chi）
- 前端：HTMX + Alpine.js + Go HTML 模板（服务端渲染）
- 数据库：SQLite（go-sqlite3）或 PostgreSQL
- 不写 REST API，HTMX 直接与服务端交互，简化前后端分离复杂度`
  },
  {
    id: 'vue-spa',
    name: 'Vue 3 SPA + Node',
    description: 'Vue 3 单页应用 + Express 后端',
    techPrompt: `技术路线要求：
- 前端：Vue 3 + Vite + Composition API + Pinia 状态管理
- 后端：Node.js + Express
- 样式：Element Plus 或 Tailwind CSS
- 前端 SPA 通过 Vite 构建，后端提供 REST API`
  },
  {
    id: 'custom',
    name: '自定义技术路线',
    description: '由 Claude 自行根据项目目标选择合适的技术栈',
    techPrompt: ''
  }
];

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

// Tech stack templates
app.get('/api/tech-templates', (req, res) => {
  res.json({ templates: TECH_TEMPLATES });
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
    apiKeyState: process.env.GEMINI_API_KEY ? 'CONFIGURED' : 'UNCONFIGURED'
  });
});

app.post('/api/settings', (req, res) => {
  const { provider, model, googleKey, deepseekKey, deepseekUrl, openaiKey, openaiUrl, openrouterKey, openrouterUrl, dashscopeKey, dashscopeUrl, feishuWebhook } = req.body;
  if (provider) setSetting('selectedProvider', provider);
  if (model) setSetting('selectedModel', model);
  // Only overwrite stored keys when a non-empty value is provided
  if (googleKey) setSetting('google_api_key', googleKey);
  if (deepseekKey) setSetting('deepseek_api_key', deepseekKey);
  if (deepseekUrl !== undefined) setSetting('deepseek_api_url', deepseekUrl);
  if (openaiKey) setSetting('openai_api_key', openaiKey);
  if (openaiUrl !== undefined) setSetting('openai_api_url', openaiUrl);
  if (openrouterKey) setSetting('openrouter_api_key', openrouterKey);
  if (openrouterUrl !== undefined) setSetting('openrouter_api_url', openrouterUrl);
  if (dashscopeKey) setSetting('dashscope_api_key', dashscopeKey);
  if (dashscopeUrl !== undefined) setSetting('dashscope_api_url', dashscopeUrl);
  if (feishuWebhook) setSetting('feishu_webhook_url', feishuWebhook);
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
  if (!fs.existsSync(resolved)) return null;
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
    app.get('*', (req, res) => {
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

  // ─── Story / Novel Writing Agent API ─────────────────────────────────────
  const { createStoryRun, getStoryRuns, getStoryRun, updateStoryRun, deleteStoryRun,
    createStoryNode, getStoryNodes, updateStoryNode } = require('./src/db/sqlite');
  const { executeStoryNode, resolveExecutionOrder } = require('./src/storyAgent');

  app.get('/api/story/runs', (req, res) => {
    res.json({ runs: getStoryRuns() });
  });

  app.post('/api/story/runs', async (req, res) => {
    const { title, theme, selectedNodes } = req.body;
    if (!title || !theme) return res.status(400).json({ error: 'title and theme required' });

    const id = Math.random().toString(36).substring(2, 9);
    const now = new Date().toISOString();
    createStoryRun({ id, title, theme, status: 'draft', createdAt: now, updatedAt: now });

    // Create nodes based on selection or all default
    const allNodes: string[] = selectedNodes || ['character', 'background', 'reference', 'story', 'chapter_outline', 'character_event', 'chapter_generate'];
    const order = resolveExecutionOrder(allNodes as any);

    for (let i = 0; i < order.length; i++) {
      const nodeType = order[i];
      const deps = nodeType === 'character' || nodeType === 'background' || nodeType === 'reference'
        ? null : order.slice(0, i).find(n => true) || null; // simple dependency
      createStoryNode({
        id: `${id}-${nodeType}`,
        runId: id,
        nodeType,
        status: 'pending',
        input: '',
        output: '',
        dependsOn: deps
      });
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

    // Update status to running
    updateStoryNode(nodeId, { status: 'running', startedAt: new Date().toISOString() });
    updateStoryRun(id, { status: 'running' });

    try {
      const output = await executeStoryNode(nodeType, input || node.input || run.theme, context || {});
      updateStoryNode(nodeId, {
        status: 'completed',
        input: input || node.input,
        output,
        completedAt: new Date().toISOString()
      });

      // Check if all nodes are completed
      const nodes = getStoryNodes(id);
      const allDone = nodes.every((n: any) => n.status === 'completed' || n.status === 'pending');
      if (nodes.every((n: any) => n.status === 'completed')) {
        updateStoryRun(id, { status: 'completed' });
      }

      res.json({ success: true, output, node: { ...node, status: 'completed', output } });
    } catch (e: any) {
      updateStoryNode(nodeId, {
        status: 'failed',
        error: e.message,
        completedAt: new Date().toISOString()
      });
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/story/runs/:id/execute-all', async (req, res) => {
    const run = getStoryRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });

    const nodes = getStoryNodes(req.params.id);
    const order = resolveExecutionOrder(nodes.map((n: any) => n.nodeType) as string[]);

    updateStoryRun(req.params.id, { status: 'running' });

    // Execute sequentially based on dependencies
    const context: Record<string, string> = {};
    const results: Record<string, any> = {};

    for (const nodeType of order) {
      const node = nodes.find((n: any) => n.nodeType === nodeType);
      if (!node || node.status === 'completed') continue;

      const nodeId = `${req.params.id}-${nodeType}`;
      updateStoryNode(nodeId, { status: 'running', startedAt: new Date().toISOString() });

      try {
        const input = node.input || run.theme;
        const output = await executeStoryNode(nodeType, input, context);
        updateStoryNode(nodeId, {
          status: 'completed',
          input,
          output,
          completedAt: new Date().toISOString()
        });

        // Store in context for downstream nodes
        context[nodeType] = output;
        results[nodeType] = { status: 'completed', output };
      } catch (e: any) {
        updateStoryNode(nodeId, {
          status: 'failed',
          error: e.message,
          completedAt: new Date().toISOString()
        });
        results[nodeType] = { status: 'failed', error: e.message };
      }
    }

    updateStoryRun(req.params.id, { status: 'completed' });
    res.json({ success: true, results });
  });

  // ─── Workflow API ─────────────────────────────────────────────────────────
  const { getStoryWorkflow, createStoryWorkflow, updateStoryWorkflow, deleteStoryWorkflow } = require('./src/db/sqlite');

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

  // Execute single node with context from upstream nodes
  app.post('/api/story/runs/:id/execute-node', async (req, res) => {
    const { nodeId, nodeType, input, edges } = req.body;

    try {
      // Build context from upstream nodes (would need to fetch their outputs)
      const context: Record<string, string> = {};

      const output = await executeStoryNode(nodeType, input, context);
      res.json({ success: true, output });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Execute full workflow
  app.post('/api/story/runs/:id/execute-workflow', async (req, res) => {
    const { nodes, edges } = req.body;
    const run = getStoryRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });

    // Topological sort based on edges
    const adj: Record<string, string[]> = {};
    const inDegree: Record<string, number> = {};
    const nodeMap: Record<string, any> = {};

    for (const node of nodes) {
      adj[node.id] = [];
      inDegree[node.id] = 0;
      nodeMap[node.id] = node;
    }
    for (const edge of edges) {
      adj[edge.fromNode].push(edge.toNode);
      inDegree[edge.toNode] = (inDegree[edge.toNode] || 0) + 1;
    }

    // Kahn's algorithm
    const queue = Object.keys(inDegree).filter(id => inDegree[id] === 0);
    const order: string[] = [];
    const context: Record<string, string> = {};
    const results: Record<string, any> = {};

    while (queue.length > 0) {
      const nodeId = queue.shift()!;
      order.push(nodeId);

      const node = nodeMap[nodeId];
      const input = node.input || run.theme;

      try {
        const output = await executeStoryNode(node.type, input, context);
        context[node.type] = output;
        results[nodeId] = { status: 'completed', output };
      } catch (e: any) {
        results[nodeId] = { status: 'failed', error: e.message };
      }

      for (const next of adj[nodeId] || []) {
        inDegree[next]--;
        if (inDegree[next] === 0) queue.push(next);
      }
    }

    res.json({ success: true, order, results });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server launched successfully at http://localhost:${PORT}`);
  });
}

bootstrap().catch(console.error);
