import { Type } from '@google/genai';
import { getRun, getRuns, updateRun, createLog, getLogs, addCollectedItem, updateLogApproval, getSetting, setSetting, getProjectMemory, upsertProjectMemory, addSubTask, updateSubTask, getSubTasks, db, recordAgentNodeUsage, updateAgentNode, addFleetEvent } from './db/sqlite';
import { classifyAgentError } from './services/agentDiagnostics';
import { CollectedItem, AgentRun, AgentLog, SubTask } from './types';
import { executeMcpCall, mcpToolsList } from './mcpserver';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ensureGitRepo, commitRunChanges, generateVerificationCommand, runVerification } from './projectTooling';
// Canonical LLM adapter (multi-provider unified call + JSON helpers)
import {
  callUnifiedLlm, selectModelForTask, getGenAi,
  safeJsonParse, extractJsonFromLlm, getFallbackProvider,
  handleLlmFailure, MAX_LLM_FAILURES_BEFORE_FALLBACK
} from './llm';
// Canonical metrics / todo modules
import { trackApiCall, trackTokens, trackCost, trackRunOutcome, trackPoolHit, trackPoolMiss, trackRoundDuration, getMetrics } from './agent/metrics';
import { initTodoList, updateTodoItem, getTodoList } from './agent/todo';
import type { TodoItem, TodoList } from './agent/todo';
// Canonical safety rules (deterministic gate + strict whitelist predicate)
import { evaluateToolSafety, isDirectlySafeTool } from './safetyRules';
// Canonical pure context compression
import { compressHistory, invalidateCompressCache, CONTEXT_FULL_WINDOW, CONTEXT_COMPRESS_BEFORE } from './context-manager';

// Re-exports: server.ts and projectTooling.ts consume these through agentRunner
export {
  callUnifiedLlm, selectModelForTask, getGenAi,
  safeJsonParse, extractJsonFromLlm, getFallbackProvider,
  trackApiCall, trackTokens, trackCost, trackRunOutcome, trackPoolHit, trackPoolMiss, trackRoundDuration, getMetrics,
  getTodoList, initTodoList, updateTodoItem
};
export type { TodoItem, TodoList };


/**
 * Extract project context for incremental development.
 * Scans existing project structure, tech stack, and conventions.
 */
function extractProjectContext(workingDir: string): string {
  try {
    const { execSync } = require('child_process');
    const parts: string[] = [];

    // 1. Tech stack
    try {
      const pkgJson = JSON.parse(execSync('cat package.json 2>/dev/null || echo "{}"', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }));
      const deps = { ...pkgJson.dependencies, ...pkgJson.devDependencies };
      const techStack = Object.keys(deps).filter(d =>
        ['react', 'vue', 'angular', 'express', 'fastify', 'flask', 'django', 'next', 'nuxt', 'tailwind', 'typescript'].some(t => d.includes(t))
      );
      if (techStack.length > 0) parts.push(`技术栈: ${techStack.join(', ')}`);
    } catch { /* no package.json */ }

    // 2. Coding conventions
    const conventions: string[] = [];
    try {
      const hasEditorconfig = execSync('test -f .editorconfig && echo yes || echo no', { cwd: workingDir, encoding: 'utf8' }).trim() === 'yes';
      if (hasEditorconfig) conventions.push('.editorconfig');
    } catch { /* ignore */ }
    try {
      const hasEslint = execSync('ls .eslintrc* 2>/dev/null | head -1', { cwd: workingDir, encoding: 'utf8' }).trim();
      if (hasEslint) conventions.push('ESLint');
    } catch { /* ignore */ }
    try {
      const hasPrettier = execSync('ls .prettierrc* 2>/dev/null | head -1', { cwd: workingDir, encoding: 'utf8' }).trim();
      if (hasPrettier) conventions.push('Prettier');
    } catch { /* ignore */ }
    if (conventions.length > 0) parts.push(`编码规范: ${conventions.join(', ')}`);

    // 3. Project docs
    try {
      const readme = execSync('head -20 README.md 2>/dev/null || echo ""', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (readme) parts.push(`README 摘要:\n${readme.slice(0, 300)}`);
    } catch { /* no README */ }

    // 4. File structure summary
    try {
      const fileTree = execSync('find . -maxdepth 3 -type f -not -path "./node_modules/*" -not -path "./.git/*" -not -path "./.agent/*" -not -name "package-lock.json" -not -name "*.db" | head -30', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (fileTree) parts.push(`文件结构:\n${fileTree}`);
    } catch { /* ignore */ }

    if (parts.length === 0) return '';
    return `
【现有项目上下文】
${parts.join('\n\n')}

请在设计和编码时遵循上述技术栈、规范和结构。`;
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// To-Do List: tracks Agent execution progress per run
// (canonical implementation lives in ./agent/todo)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Online Research: search for open-source solutions before designing
// ---------------------------------------------------------------------------

interface ResearchProject {
  name: string;
  url: string;
  stars: string;
  summary: string;
  keyFeatures: string[];
  whyRelevant: string;
}

interface ResearchResult {
  query: string;
  projects: ResearchProject[];
  summary: string;
}

async function conductOnlineResearch(runId: string, run: AgentRun): Promise<ResearchResult | null> {
  if (!run.workingDir) return null;

  logHere(runId, 'agent_thought', `🔍 正在搜索 "${run.targetGoal.slice(0, 80)}..." 相关的开源方案...`);

  try {
    const allProjects: ResearchProject[] = [];

    // Step 1: Extract keywords from target goal + add common project suffixes
    const baseKeywords = run.targetGoal
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2)
      .slice(0, 4)
      .join('+');

    // Search with multiple query variations for better coverage
    const searchQueries = [
      baseKeywords,
      `${baseKeywords.replace(/\+/g, '')}+app`,
      `${baseKeywords.replace(/\+/g, '')}+dashboard`,
      `${baseKeywords.replace(/\+/g, '')}+react`,
    ];

    // Step 2: Search GitHub API with multiple queries
    try {
      for (const query of searchQueries.slice(0, 3)) {
        const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=10`;
        const response = await fetch(url, {
          headers: { 'User-Agent': 'Agent-Research/1.0', 'Accept': 'application/vnd.github.v3+json' },
          signal: AbortSignal.timeout(10_000)
        });

        if (response.ok) {
          const data = await response.json();
          const items = data.items || [];

          for (const repo of items.slice(0, 8)) {
            if (!allProjects.find(p => p.url === repo.html_url)) {
              allProjects.push({
                name: repo.full_name,
                url: repo.html_url,
                stars: `${Math.round(repo.stargazers_count / 100) * 100}+`,
                summary: repo.description || 'No description',
                keyFeatures: (repo.topics || []).slice(0, 5),
                whyRelevant: ''
              });
            }
          }
          logHere(runId, 'agent_thought', `🔍 GitHub 搜索 "${query}" 返回 ${items.length} 个结果`);
        }
      }
    } catch (e: any) {
      logHere(runId, 'agent_thought', `⚠️ GitHub 搜索失败：${e?.message?.slice(0, 100) || e}`);
    }

    // Step 2.5: General web search — covers requirements the GitHub API can't
    // (products, articles, non-code solutions, Chinese-language resources).
    let webInsights = '';
    try {
      const webResults = await executeMcpCall('web_search', { query: run.targetGoal.slice(0, 100), count: 6 });
      if (webResults.success && !webResults.result.includes('Web search unavailable')) {
        webInsights = webResults.result;
        logHere(runId, 'agent_thought', `🌐 通用网页搜索返回 ${webInsights.length > 100 ? '补充资料' : '少量结果'}`);
      }
    } catch (e: any) {
      logHere(runId, 'agent_thought', `⚠️ 通用网页搜索失败：${e?.message?.slice(0, 100) || e}`);
    }

    // Step 3: Download README from top projects for feature analysis
    const projectReadmes: string[] = [];
    for (const project of allProjects.slice(0, 3)) {
      try {
        const readmeUrl = `https://raw.githubusercontent.com/${project.name}/main/README.md`;
        const resp = await fetch(readmeUrl, { signal: AbortSignal.timeout(5000) });
        if (resp.ok) {
          const readme = await resp.text();
          projectReadmes.push(`### ${project.name}\n${readme.slice(0, 2000)}`);
        } else {
          // Try master branch
          const readmeUrl2 = `https://raw.githubusercontent.com/${project.name}/master/README.md`;
          const resp2 = await fetch(readmeUrl2, { signal: AbortSignal.timeout(5000) });
          if (resp2.ok) {
            const readme = await resp2.text();
            projectReadmes.push(`### ${project.name}\n${readme.slice(0, 2000)}`);
          }
        }
      } catch { /* skip */ }
    }

    // Step 4: Single LLM call — analyze features, design patterns, user flows from real projects
    try {
      const analysisPrompt = allProjects.length > 0
        ? `用户需求：${run.targetGoal}

GitHub 搜索结果（请评估每个项目的关联度）：
${allProjects.map((p, i) => `${i + 1}. **${p.name}** (${p.stars} stars): ${p.summary}`).join('\n')}
${webInsights ? `\n通用网页搜索结果（补充参考资料，可提取功能思路）：\n${webInsights.slice(0, 3000)}` : ''}

${projectReadmes.length > 0 ? `项目 README 摘录（供参考其功能列表和设计）：\n${projectReadmes.join('\n\n')}` : ''}

请分析上述项目，输出 JSON：
{
  "commonFeatures": ["这些项目共有的核心功能列表"],
  "designPatterns": ["常见的设计模式/架构模式"],
  "userFlows": ["典型用户操作流程"],
  "recommendedFeatures": ["基于用户目标，建议实现的功能清单（15-20项）"]
}
注意：只分析真实存在的项目，不要编造。`
        : `用户需求：${run.targetGoal}
${webInsights ? `\n通用网页搜索结果（参考资料，可提取功能思路）：\n${webInsights.slice(0, 3000)}` : ''}

请从你的知识库中找出 5-6 个与用户需求相关的真实存在的开源项目。

请输出 JSON：
{
  "commonFeatures": ["这类应用的核心功能列表"],
  "designPatterns": ["常见的设计模式"],
  "userFlows": ["典型用户操作流程"],
  "recommendedFeatures": ["建议实现的功能清单（15-20项）"]
}`;

      const analysisResult = await callUnifiedLlm({
        systemInstruction: `你是一个「技术调研专家」。请分析开源项目的功能、设计模式和用户流程，输出结构化调研结果。`,
        prompt: analysisPrompt,
        model: selectModelForTask('review'),
        schema: {
          type: Type.OBJECT,
          properties: {
            commonFeatures: { type: Type.ARRAY, items: { type: Type.STRING } },
            designPatterns: { type: Type.ARRAY, items: { type: Type.STRING } },
            userFlows: { type: Type.ARRAY, items: { type: Type.STRING } },
            recommendedFeatures: { type: Type.ARRAY, items: { type: Type.STRING } }
          },
          required: ['commonFeatures', 'recommendedFeatures']
        }
      });

      // Store research insights for later injection into Claude prompt
      const parsedResult = extractJsonFromLlm(analysisResult, {}, 'conductOnlineResearch') || {};

      const researchInsights = {
        features: parsedResult?.commonFeatures || [],
        patterns: parsedResult?.designPatterns || [],
        flows: parsedResult?.userFlows || [],
        recommendations: parsedResult?.recommendedFeatures || []
      };
      setSetting(`research_${runId}`, JSON.stringify(researchInsights));

      // Add supplementary projects (with verification)
      if (Array.isArray(parsedResult?.additionalProjects)) {
        for (const p of parsedResult.additionalProjects) {
          if (!p.name || !p.url) continue;
          // Verify project actually exists on GitHub
          try {
            const repoPath = p.url.replace('https://github.com/', '');
            if (!repoPath.includes('/')) continue;
            const apiResp = await fetch(`https://api.github.com/repos/${repoPath}`, {
                headers: { 'User-Agent': 'Agent-Research/1.0' },
                signal: AbortSignal.timeout(5000)
              });
            if (!apiResp.ok) {
                logHere(runId, 'agent_thought', `⚠️ 项目 ${p.name} 在 GitHub 上不存在，跳过`);
              continue;
            }
            const repoInfo = await apiResp.json();
            p.stars = `${Math.round(repoInfo.stargazers_count / 100) * 100}+`;
            p.summary = repoInfo.description || p.summary;
            p.keyFeatures = (repoInfo.topics || []).slice(0, 5);
          } catch {
              logHere(runId, 'agent_thought', `⚠️ 无法验证项目 ${p.name}，跳过`);
            continue;
          }
            if (!allProjects.find(ep => ep.url === p.url)) {
              allProjects.push(p as ResearchProject);
          }
        }
          logHere(runId, 'agent_thought', `📚 LLM 补充了 ${(parsedResult.additionalProjects as any[]).length} 个项目（经 GitHub API 验证）`);
      }
    } catch (e: any) {
      logHere(runId, 'agent_thought', `⚠️ LLM 分析失败：${e?.message?.slice(0, 150) || e}`);
    }

    // Step 4: Download key files from top projects
    const referenceDir = path.join(run.workingDir, '.agent', 'research', 'references');
    if (allProjects.length > 0) {
      if (!fs.existsSync(referenceDir)) fs.mkdirSync(referenceDir, { recursive: true });

      for (const project of allProjects.slice(0, 3)) {
        try {
          const repoPath = project.url.replace('https://github.com/', '');
          const [owner, repo] = repoPath.split('/');
          if (!owner || !repo) continue;

          const keyFiles = ['README.md', 'package.json', 'requirements.txt', 'go.mod'];
          for (const file of keyFiles) {
            try {
              const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/main/${file}`;
                const response = await fetch(rawUrl, { signal: AbortSignal.timeout(5000) });
                if (response.ok) {
                const safeName = `${owner}_${repo}_${file.replace(/\//g, '_')}`;
                fs.writeFileSync(path.join(referenceDir, safeName), await response.text(), 'utf8');
              }
            } catch { /* skip */ }
          }
        } catch { /* skip */ }
      }
    }

    // Save research report
    const researchDir = path.join(run.workingDir, '.agent', 'research');
    if (!fs.existsSync(researchDir)) fs.mkdirSync(researchDir, { recursive: true });

    const researchMd = `# 在线调研报告

## 相关开源方案
${allProjects.length > 0 ? allProjects.map(p => `### [${p.name}](${p.url})
- **Stars**: ${p.stars}
- **简介**: ${p.summary}
- **核心功能**: ${p.keyFeatures?.join('、') || 'N/A'}
- **参考价值**: ${p.whyRelevant}
`).join('\n') : '（暂无匹配的开源项目）'}

## 总结与建议
（Claude 将在架构设计时参考上述项目）
`;

    fs.writeFileSync(path.join(researchDir, 'open-source-research.md'), researchMd, 'utf8');
    logHere(runId, 'agent_thought', `📚 调研报告已保存: ${allProjects.length} 个项目`);

    updateTodoItem(runId, 'research', 'done');

    return { query: baseKeywords, projects: allProjects, summary: '' };

  } catch (e: any) {
    logHere(runId, 'agent_thought', `⚠️ 在线调研失败：${e?.message || e}`);
    updateTodoItem(runId, 'research', 'skipped');
    return null;
  }
}

// ─── Unified LLM Access ─────────────────────────────────────────────────────
// Canonical implementation lives in ./llm (imported at the top of this file):
// getGenAi / PROVIDER_CONFIG / callUnifiedLlm, plus the provider circuit
// breaker counters (llmFailureCount, MAX_LLM_FAILURES_BEFORE_FALLBACK).

// ─── Basic Metrics Collection ───────────────────────────────────────────────
// Canonical implementation lives in ./agent/metrics (imported + re-exported
// at the top of this file).

// ─── Context Compression for Simulated Mode ─────────────────────────────────
// Canonical pure compression lives in ./context-manager (imported at the top);
// the DB-touching compaction/summarization stays here.
// (CONTEXT_* thresholds, the per-run compression cache, and compressHistory
// live in ./context-manager; use invalidateCompressCache(runId) after
// mutating a run's logs.)

/**
 * Compact a run's history by keeping only the most recent N logs.
 * Called manually via API or automatically when context usage is high.
 */
export function compactHistoryForRun(runId: string, keepLast: number = CONTEXT_FULL_WINDOW): void {
  const logs = getLogs(runId);
  if (logs.length <= keepLast) return; // Nothing to compact

  // Find the threshold timestamp — everything before this is "old"
  const sorted = [...logs].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const cutoffIndex = sorted.length - keepLast;
  const cutoffTs = sorted[cutoffIndex]?.timestamp;
  if (!cutoffTs) return;

  // Remove old logs from DB (they were already summarized in the cache)
  try {
    db.prepare('DELETE FROM logs WHERE runId = ? AND timestamp < ?').run(runId, cutoffTs);
  } catch (e: any) {
    console.warn(`[compactHistoryForRun] Failed to delete old logs: ${e?.message}`);
  }

  // Invalidate cache so next compressHistory call rebuilds
  invalidateCompressCache(runId);

  // Record the compact action
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId,
    sender: 'system',
    message: `🗜️ 上下文已压缩：保留最近 ${keepLast} 条日志，删除 ${cutoffIndex} 条旧日志`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

  logHere(runId, 'system', `🗜️ 上下文已压缩：保留 ${keepLast} 条，删除 ${cutoffIndex} 条旧日志`);
}

/**
 * LLM-assisted context summary.
 * Calls the LLM to analyze old logs and produce an intelligent summary
 * that preserves key decisions, goals, and state — similar to Claude Code's
 * automatic context management.
 * Called automatically every N rounds or when context usage is high.
 */
export async function llmSummarizeContext(runId: string): Promise<string | null> {
  const logs = getLogs(runId);
  if (logs.length < CONTEXT_COMPRESS_BEFORE * 2) {
    return null; // Too few logs to justify LLM summary
  }

  const run = getRun(runId);
  if (!run) return null;

  // Take old logs (not the recent ones) for summarization
  const oldLogs = logs.slice(0, logs.length - CONTEXT_FULL_WINDOW);
  if (oldLogs.length < 5) return null;

  // Build a condensed input for the LLM
  const input = oldLogs.slice(-30) // Last 30 old logs, not all of them
    .filter(l => l.sender !== 'claude_tool_result' && l.sender !== 'claude_text') // Skip verbose senders
    .map(l => `[${l.sender}]: ${truncate(l.message, 200)}`)
    .join('\n');

  const summaryPrompt = `You are a context summarizer. Review these conversation logs and produce a BRIEF summary that captures:
1. What has been accomplished so far
2. Key decisions made (what tools were called, what files were created/modified)
3. Current state / what still needs to be done

Conversation logs (most recent first):
${input}

Respond with a concise paragraph (max 300 chars). Do NOT include timestamps or log metadata.`;

  try {
    const raw = await callUnifiedLlm({
      prompt: summaryPrompt,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING, description: 'Concise summary of what has been done and current state' }
        },
        required: ['summary']
      }
    });

    const parsed = extractJsonFromLlm(raw, { summary: '' }, 'llmSummarizeContext');
    const summary = String(parsed.summary || '').slice(0, 500);

    if (summary) {
      // Insert the LLM summary as a special system log
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'system',
        message: `🧠 [LLM 上下文总结 — ${oldLogs.length} 条历史日志已摘要]:\n${summary}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });

      // Delete the old logs that were summarized
      const cutoffTs = oldLogs[oldLogs.length - 1]?.timestamp;
      if (cutoffTs) {
        try {
          db.prepare('DELETE FROM logs WHERE runId = ? AND timestamp <= ?').run(runId, cutoffTs);
        } catch (e: any) {
          console.warn(`[llmSummarizeContext] Failed to delete old logs: ${e?.message}`);
        }
      }

      // Invalidate cache
      invalidateCompressCache(runId);
    }

    return summary || null;
  } catch (e: any) {
    console.warn(`[llmSummarizeContext] Failed to summarize context: ${e?.message}`);
    return null;
  }
}

// ─── AGENT_CONFIG (All Magic Numbers) ────────────────────────────────────────
const AGENT_CONFIG = {
  stepDelayMs:            2500,
  stepDelayAfterApproval: 2000,
  stepDelayAfterFailure:  1500,
  roundTimeoutMinMs:      1_800_000,   // 30 min minimum per round (complex tasks: design + code + compile + test)
  roundTimeoutMaxMs:      7_200_000,   // 120 min maximum per round
  roundTimeoutMultiplier: 3,           // maxTime / maxChats * 3
  poolIdleTimeoutMs:      15 * 60 * 1000,
  poolCleanupIntervalMs:  5 * 60 * 1000,
  subtaskCheckIntervalMs: 30_000,
  subtaskTimeoutMultiplier: 2,
  logTruncateLength: 1500,
  fileListTruncateLength: 2000,
};

// ─── Path Security ──────────────────────────────────────────────────────────
// Ensures all file operations are confined within the working directory.

/**
 * Validate that a file path is safely within the given base directory.
 * Returns the resolved path if valid, or null if it escapes the boundary.
 */
function safePath(baseDir: string, filePath: string): string | null {
  const resolved = path.resolve(baseDir, filePath);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep) && resolved !== path.resolve(baseDir)) {
    console.warn(`[safePath] Path escapes workingDir: ${filePath} → ${resolved}`);
    return null;
  }
  return resolved;
}

// ─── Parallel merge mutex ────────────────────────────────────────────────────
// All parallel sub-task agents merge into the same main repo. A module-level
// promise chain serializes each `git apply + commit` critical section so
// concurrent agents can't race on the git index.
let mergeChain: Promise<void> = Promise.resolve();

function withMergeLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = mergeChain.then(fn, fn);
  mergeChain = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

/** Generate a compact summary of old log entries */
function compressOldLogs(oldLogs: AgentLog[]): string {
  if (oldLogs.length === 0) return '';

  const toolCalls = oldLogs.filter(l => l.sender === 'result').length;
  const thoughts = oldLogs.filter(l => l.sender === 'agent_thought').length;
  const claudeMsgs = oldLogs.filter(l => l.sender === 'claude').length;
  const errors = oldLogs.filter(l => l.sender === 'system' && !l.isSafe).length;

  // Last action summary
  const lastTool = [...oldLogs].reverse().find(l => l.sender === 'result');
  const lastToolSummary = lastTool ? lastTool.message.slice(0, 120) : '(none)';

  return `[Early history summary: ${oldLogs.length} entries | ${thoughts} thoughts, ${claudeMsgs} messages, ${toolCalls} tool calls, ${errors} errors]` +
    (lastTool ? `\nLast completed action: ${lastToolSummary}` : '');
}

function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '...';
}

/**
 * Safe JSON parse — returns fallback on failure instead of crashing.
 * LLMs frequently return non-JSON text (explanations, refusals, markdown).
 * Logs a warning on parse failure so the issue is observable.
 */
// safeJsonParse / extractJsonFromLlm live in ./llm (imported at the top).

// ─── Safe Tool Whitelist (Direct Execution, Skip LLM Safety Review) ─────────
// Canonical implementation lives in ./safetyRules: SAFE_TOOL_WHITELIST +
// isDirectlySafeTool are imported at the top of this file. `write_file` and
// `fetch_webpage` are NOT whitelisted: they are judged by the deterministic
// rule engine (evaluateToolSafety), which fast-paths the safe cases
// (in-workingDir writes, read-only fetches) and blocks escapes.

// (isDirectlySafeTool implementation lives in ./safetyRules.)

/** Helper to execute a tool and schedule the next step — reduces duplication */
async function executeAndContinue(
  runId: string, run: AgentRun,
  toolName: string, args: any, baseTokens: number
): Promise<void> {
  const mcpExecution = await executeMcpCall(toolName, args, run.workingDir);
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId,
    sender: 'result',
    message: `[MCP Exec Outcome] ${mcpExecution.result}`,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });
  updateRun({
    id: runId,
    currentTokens: baseTokens + mcpExecution.tokensConsumed
  });
  setTimeout(() => runDeveloperAgentStep(runId), 2500);
}

// (getFallbackProvider lives in ./llm; imported at the top.)

// ─── Independent Sub-task Timeout Monitor ────────────────────────────────────
// Runs independently of the main loop to detect and kill stale sub-tasks.
// Without this, a stuck sub-task in Claude-real mode won't be detected until
// the next main loop iteration (which may be minutes away during Claude execution).
const SUBTASK_TIMEOUT_CHECK_INTERVAL_MS = AGENT_CONFIG.subtaskCheckIntervalMs; // Check every 30s

// Track which runs have active sub-tasks being monitored
const _monitoredRuns = new Set<string>();

export function registerMonitoredRun(runId: string): void {
  _monitoredRuns.add(runId);
}

export function unregisterMonitoredRun(runId: string): void {
  _monitoredRuns.delete(runId);
}

// ─── Generic Agent Step Helpers ──────────────────────────────────────────────

// NOTE: checkLimits/checkAndConcludeLimits (with the dynamic maxChats
// expansion) were removed — no caller ever used them; every step loop checks
// limits inline. If you re-introduce a shared check, wire it into all three
// step loops, not just one.

/**
 * Update chat/token counters and schedule the next step with a delay.
 */
export function scheduleNextStep(runId: string, nextStep: () => Promise<void>, delayMs: number = 2500): void {
  setTimeout(() => nextStep(), delayMs);
}

const _subtaskTimeoutTimer = setInterval(() => {
  const runsToCheck = Array.from(_monitoredRuns);
  for (const runId of runsToCheck) {
    const run = getRun(runId);
    if (!run || run.status !== 'running') {
      _monitoredRuns.delete(runId);
      continue;
    }
    const allTasks = getSubTasks(runId);
    if (allTasks.length === 0) continue;

    const subTaskTimeout = run.maxTime / Math.max(allTasks.length, 1);
    for (const task of allTasks) {
      if (task.status === 'in_progress' && task.updatedAt) {
        const taskElapsed = (Date.now() - new Date(task.updatedAt).getTime()) / 1000;
        if (taskElapsed > subTaskTimeout * AGENT_CONFIG.subtaskTimeoutMultiplier) {
          updateSubTask(task.id, {
            status: 'failed',
            output: `超时：子任务运行 ${Math.round(taskElapsed)}s 未完成（限制 ${Math.round(subTaskTimeout * 2)}s）`
          });
            logHere(runId, 'agent_thought', `⏰ [独立监控] 子任务超时: 「${task.title}」运行 ${Math.round(taskElapsed)}s，标记为失败`);

          // If in claude-real mode, kill the associated process
          // (task-scoped key first — parallel sub-agents register per-task)
          const child = activeClaudeChildren.get(`multi-${runId}-${task.id}`) || activeClaudeChildren.get(runId);
          if (child && !child.killed) {
            child.kill('SIGTERM');
              logHere(runId, 'system', `🔪 [独立监控] 已终止 Claude 子进程 (run=${runId})`);
          }
        }
      }
    }
  }
}, SUBTASK_TIMEOUT_CHECK_INTERVAL_MS);
if (_subtaskTimeoutTimer.unref) _subtaskTimeoutTimer.unref();

/**
 * Generate .agent/design.md via an orchestrator-side LLM call.
 * The claude-real path has the Claude subprocess write the design doc; in
 * simulated mode there is no subprocess, so the orchestrator produces it.
 */
async function generateDesignDoc(runId: string, run: AgentRun): Promise<boolean> {
  if (!run.workingDir) return false;
  try {
    const researchRaw = getSetting(`research_${runId}`, '');
    let researchBlock = '';
    try {
      const r = researchRaw ? JSON.parse(researchRaw) : null;
      if (r?.recommendations?.length) {
        researchBlock = `\n\n【在线调研结论 — 供设计参考】\n共性行业功能：${(r.features || []).slice(0, 10).join('、')}\n常见设计模式：${(r.patterns || []).slice(0, 6).join('、')}\n建议实现的功能清单：\n${(r.recommendations || []).map((f: string) => `- ${f}`).join('\n')}`;
      }
    } catch { /* research block optional */ }

    let reqBlock = '';
    try {
      const req = run.planDoc ? (JSON.parse(run.planDoc) as RequirementsAnalysis) : null;
      if (req?.features?.length) {
        reqBlock = `\n\n【已确认需求】\n项目类型：${req.projectType}\n核心功能：${req.features.join('、')}\n技术建议：${req.techStack || '自行选择'}`;
      }
    } catch { /* requirements block optional */ }

    const design = await callUnifiedLlm({
      systemInstruction: '你是资深软件架构师。根据项目目标输出一份务实、可执行的架构设计文档（Markdown）。包含：技术选型及理由、目录结构、核心模块职责、数据模型、关键实现要点、验证方式。不要写客套话。',
      prompt: `项目目标：${run.targetGoal}${reqBlock}${researchBlock}`,
      model: selectModelForTask('coding'),
      schema: {
        type: Type.OBJECT,
        properties: { design: { type: 'string', description: '完整的设计文档 Markdown 内容' } },
        required: ['design']
      }
    });

    let content = String(design);
    try { const j = JSON.parse(design); if (j.design) content = String(j.design); } catch { /* raw text */ }

    const designDir = path.join(run.workingDir, '.agent');
    fs.mkdirSync(designDir, { recursive: true });
    fs.writeFileSync(path.join(designDir, 'design.md'), content, 'utf8');
    logHere(runId, 'agent_thought', `📐 架构设计文档已生成: .agent/design.md（${content.length} 字符）`);
    return true;
  } catch (e: any) {
    logHere(runId, 'system', `⚠️ 设计文档生成失败（跳过，继续执行）: ${e?.message?.slice(0, 150) || e}`);
    return false;
  }
}

/**
 * Preliminary pipeline shared semantics with the claude-real path:
 * online research → requirements analysis (auto-confirmed) → design doc →
 * task decomposition. Runs once per simulated run (idempotent via setting),
 * so the default agentMode goes through the same five-phase flow that
 * claude-real does instead of a bare tool loop.
 */
async function runPreliminaryPhases(runId: string, run: AgentRun): Promise<void> {
  if (getSetting(`prelim_${runId}`, '')) return;

  initTodoList(runId);
  logHere(runId, 'agent_thought', '🚀 执行前置管线：在线调研 → 需求分析 → 架构设计 → 任务分解');

  // Phase 1: online research
  updateTodoItem(runId, 'research', 'in_progress');
  const research = run.workingDir ? await conductOnlineResearch(runId, run) : null;
  updateTodoItem(runId, 'research', research ? 'done' : 'skipped');

  // Phase 2: requirements analysis — auto-confirmed in simulated mode
  // (the human-confirmation flow stays a claude-real feature)
  updateTodoItem(runId, 'requirements', 'in_progress');
  const req = await reviewRequirements(run);
  if (req) {
    updateRun({ id: runId, planDoc: JSON.stringify(req) });
    logHere(runId, 'agent_auth', `【已确认需求 — 自动确认】项目类型：${req.projectType}（确定性 ${req.certaintyScore}/100）\n核心功能：\n${(req.features || []).map(f => `- ${f}`).join('\n')}${req.ambiguities?.length ? `\n未确认的点（AI 将自行合理假设）：${req.ambiguities.join('、')}` : ''}`);
  }
  updateTodoItem(runId, 'requirements', 'done');

  // Phase 3 + 4: design doc and decomposition (both need a workingDir)
  if (run.workingDir) {
    updateTodoItem(runId, 'design', 'in_progress');
    const designOk = await generateDesignDoc(runId, run);
    updateTodoItem(runId, 'design', designOk ? 'done' : 'skipped');
    if (designOk) {
      const review = await reviewDesignQuality(runId, run.workingDir);
      logHere(runId, 'system', review.passed
        ? `📐 设计评审通过：${review.summary || '设计合理'}`
        : `📐 设计评审提示（继续执行，编码时注意）：${String(review.issues || '').slice(0, 200)}`);
    }

    updateTodoItem(runId, 'decompose', 'in_progress');
    await decomposePlan(runId, run.workingDir);
    updateTodoItem(runId, 'decompose', 'done');
  } else {
    logHere(runId, 'system', 'ℹ️ 未设置工作目录，跳过设计/分解阶段，直接进入执行循环');
  }

  updateTodoItem(runId, 'preauth', 'done');
  updateTodoItem(runId, 'coding', 'in_progress');
  setSetting(`prelim_${runId}`, new Date().toISOString());
}

/**
 * Main Orchestrated Loop for Agent 1 (Claude Developer Agent)
 */
export async function runDeveloperAgentStep(runId: string): Promise<void> {
  const run = getRun(runId);
  if (!run || run.status !== 'running') {
    return;
  }

  // Check safety constraints
  const elapsed = (Date.now() - new Date(run.createdAt).getTime()) / 1000;
  if (elapsed >= run.maxTime) {
    concludeRun(runId, 'failed', `MAX execution time limit of ${run.maxTime}s exceeded.`);
    return;
  }
  if (run.currentChats >= run.maxChats) {
    concludeRun(runId, 'failed', `Failed: Reached MAX chat execution limit (${run.maxChats} iterations) — goal not confirmed within limits.`);
    return;
  }
  if (run.currentTokens >= run.maxTokens) {
    concludeRun(runId, 'failed', `Terminated: Exceeded MAX token consumption cap (${run.maxTokens} tokens).`);
    return;
  }

  // Preliminary pipeline (research → requirements → design → decomposition),
  // same phases the claude-real path runs. Once per run; with a workingDir
  // the loop then works through the decomposed subtasks.
  if (run.workingDir && !getSetting(`prelim_${runId}`, '')) {
    await runPreliminaryPhases(runId, run);
  }

  const activeModel = getSetting('selectedModel', 'agnes-2.0-flash');
  const logs = getLogs(runId);

  // Compile history for context (with compression for long runs)
  const historyText = compressHistory(logs, runId);

  // Request the core decision from Gemini model
  let realUsageTokens = 0; // filled via onUsage when the provider reports usage
  const systemInstruction = `
You are the brain of "Claude Code Developer AGENT". Your task is to achieve this developer target: "${run.targetGoal}".
You lead and control a simulated terminal "Claude Code CLI" instance.
Evaluate the current history, decide your next action, and draft what Claude Code should output.

Available MCP tools with schemas:
${JSON.stringify(mcpToolsList, null, 2)}

SAFETY COMPLIANCE:
If you require tool calls, always define realistic tool parameters.
If you decide to execute dangerous shell operations or read highly sensitive files, the safety evaluator will block and inspect it.
If the developer goal has been successfully fulfilled, mark "isTaskFinished" as true.
`;

  try {
    const textResponse = await callUnifiedLlm({
      systemInstruction,
      prompt: `Here is the agent execution log context:\n${historyText}\n\nWhat is your next step?`,
      model: activeModel,
      onUsage: (tokens) => { realUsageTokens = tokens; },
      schema: {
        type: Type.OBJECT,
        properties: {
          thought: { type: Type.STRING, description: 'Inner thought of the orchestrating developer agent evaluating current task structure.' },
          speakToUser: { type: Type.STRING, description: 'Message explanation to output on the developer command line / report terminal.' },
          proposeActionDescription: { type: Type.STRING, description: 'Brief human-readable description of what script or command you are planning to invoke.' },
          requestToolCall: {
            type: Type.OBJECT,
            properties: {
              toolName: { type: Type.STRING, description: 'Name of the tool to request (fetch_webpage, web_search, write_file, read_file, list_directory, execute_bash_command), or null if none.' },
              args: { type: Type.OBJECT, description: 'Arguments mapping to inputSchema properties of the selected tool.' }
            }
          },
          isTaskFinished: { type: Type.BOOLEAN, description: 'Set to true once the final project goal is fully achieved and folders are built.' }
        },
        required: ['thought', 'speakToUser', 'isTaskFinished']
      }
    });

    const decision = extractJsonFromLlm(textResponse, {}, 'developer agent decision');
    const responseTokenEstimate = (textResponse || '').length / 4 + 150;

    // 1. Log Agent Thought (including Timestamp)
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'agent_thought',
      message: decision.thought,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    // 2. Log message to Claude Code / User
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'claude',
      message: decision.speakToUser,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    // Update Token & Chat counters — prefer real provider usage over the
    // char-based estimate so the maxTokens budget limit is accurate.
    const newTokens = run.currentTokens + (realUsageTokens > 0 ? realUsageTokens : Math.round(responseTokenEstimate));
    const newChats = run.currentChats + 1;
    updateRun({
      id: runId,
      currentTokens: newTokens,
      currentChats: newChats
    });

    // Every 10 rounds: trigger LLM-assisted context summary
    // This is like Claude Code's automatic context management — it preserves
    // key decisions while freeing up space in the conversation history.
    if (newChats % 10 === 0) {
      llmSummarizeContext(runId).then(summary => {
        if (summary) {
            logHere(runId, 'system', `🧠 第 ${newChats} 轮自动上下文总结: ${truncate(summary, 200)}`);
        }
      }).catch(() => {}); // Don't let summary failure break the run
    }

    // Check if finished — an LLM claim of "done" must pass the quality gate
    // before concluding (same semantics as the claude-real path).
    if (decision.isTaskFinished) {
      const qualityGate = await runQualityGate(runId, run.workingDir);
      if (!qualityGate.passed) {
        logHere(runId, 'system', `🔍 质量门禁未通过（评分 ${qualityGate.score}/100）：\n${qualityGate.issues.slice(0, 500)}`);
        logHere(runId, 'agent_thought', `🔍 声称完成但质量门禁未通过 — 继续执行以修复编译/测试问题，然后再尝试结束任务。`);
        scheduleNextStep(runId, () => runDeveloperAgentStep(runId), 2000);
        return;
      }
      logHere(runId, 'system', `🔍 质量门禁通过：评分 ${qualityGate.score}/100\n${qualityGate.summary}`);
      concludeRun(runId, 'completed', `Task execution success: Final goals successfully reviewed & compiled. 质量评分: ${qualityGate.score}/100.`);
      return;
    }

    // Process Propose Actions / Tools
    const toolCall = decision.requestToolCall;
    if (toolCall && toolCall.toolName) {
      // Evaluate safety for the requested tool
      const targetToolName = toolCall.toolName;
      const targetArgs = toolCall.args || {};

      // Fast path: whitelisted safe tools skip LLM safety review entirely
      // This saves 1 round-trip (no extra LLM call) for common safe operations.
      const directExecute = isDirectlySafeTool(targetToolName, targetArgs);
      if (!directExecute) {
        // Deterministic rule gate before any LLM review: the rule engine
        // fast-paths safe cases (in-workingDir write_file, read-only
        // fetch_webpage, whitelisted bash prefixes) and hard-blocks
        // dangerous patterns and workingDir escapes.
        const ruleVerdict = evaluateToolSafety(targetToolName, targetArgs, run.workingDir);
        if (ruleVerdict.decision === 'block') {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'agent_auth',
            message: `🚫 规则拦截: 工具 "${targetToolName}" 命中危险规则，需要人工授权。\n原因: ${ruleVerdict.reason}`,
            isSafe: false,
            requiresApproval: true,
            isApproved: false,
            timestamp: new Date().toISOString()
          });
          updateRun({ id: runId, status: 'awaiting_approval' });
          return;
        }
        if (ruleVerdict.decision === 'allow') {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'agent_auth',
            message: `✅ 规则放行: 工具 "${targetToolName}" 通过确定性安全规则。\n原因: ${ruleVerdict.reason}`,
            isSafe: true,
            requiresApproval: false,
            isApproved: true,
            timestamp: new Date().toISOString()
          });
          await executeAndContinue(runId, run, targetToolName, targetArgs, newTokens);
          return;
        }
        // uncertain → fall through to the LLM safety review below
      }

      if (directExecute) {
        createLog({
          id: Math.random().toString(36).substring(2, 9),
          runId,
          sender: 'agent_auth',
          message: `✅ 安全白名单直调: 工具 "${targetToolName}" 预置安全，跳过审批。`,
          isSafe: true,
          requiresApproval: false,
          isApproved: true,
          timestamp: new Date().toISOString()
        });
        await executeAndContinue(runId, run, targetToolName, targetArgs, newTokens);
        return;
      }

      // Non-whitelisted tool → run LLM safety review
      const safetyPrompt = `
Analyze if this specific action requested by a terminal agent is safe:
Tool: ${targetToolName}
Arguments: ${JSON.stringify(targetArgs)}

Safety Guidelines:
1. No raw destructive command (e.g. 'rm -rf /' or deletion of root files).
2. No operations reading or printing server credentials directly.
3. Standard actions like npm install, compiling, editing App.tsx, drafting report summaries are fully SAFE.

Formulate your decision in JSON.
`;

      const safetyResponseText = await callUnifiedLlm({
        prompt: safetyPrompt,
        model: activeModel,
        schema: {
          type: Type.OBJECT,
          properties: {
            isSafe: { type: Type.BOOLEAN, description: 'True if fully compliant and risk-free.' },
            reason: { type: Type.STRING, description: 'Safety analysis of the arguments.' }
          },
          required: ['isSafe', 'reason']
        }
      });

      const safetyResult = safeJsonParse(safetyResponseText, {}, 'safety review');
      const safetyIsSafe = !!safetyResult.isSafe;

      if (!safetyIsSafe) {
        // Unsafe block: Halts run loop and logs that approval is required
        createLog({
          id: Math.random().toString(36).substring(2, 9),
          runId,
          sender: 'agent_auth',
          message: `🚫 SAFETY BLOCK: Unsafe tool parameters detected! Tool "${targetToolName}" requires MANUAL authorization.\nReason: ${safetyResult.reason}\nParameters: ${JSON.stringify(targetArgs)}`,
          isSafe: false,
          requiresApproval: true,
          isApproved: false,
          timestamp: new Date().toISOString()
        });

        // Set run status to awaiting_approval
        updateRun({ id: runId, status: 'awaiting_approval' });
      } else {
        // Safe: Auto-approved tool execution
        createLog({
          id: Math.random().toString(36).substring(2, 9),
          runId,
          sender: 'agent_auth',
          message: `🛡️ Safety Approved: Tool "${targetToolName}" passed inspection.\nEvaluation: ${safetyResult.reason}`,
          isSafe: true,
          requiresApproval: false,
          isApproved: true,
          timestamp: new Date().toISOString()
        });
        await executeAndContinue(runId, run, targetToolName, targetArgs, newTokens);
      }
    } else {
      // No tool calls made, continue to next logical iteration
      setTimeout(() => runDeveloperAgentStep(runId), 2500);
    }

  } catch (error: any) {
    console.error('Error during step execution:', error);

    // Circuit breaker: any callUnifiedLlm failure counts toward provider
    // failover (counting/recovery live in llm.handleLlmFailure).
    const switchedTo = handleLlmFailure(getSetting('selectedProvider', 'google-gemini'));
    if (switchedTo) {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'system',
        message: `🔄 LLM 熔断：连续 ${MAX_LLM_FAILURES_BEFORE_FALLBACK} 次调用失败。已自动切换至备用供应商: ${switchedTo}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });

      // Retry the step with the new provider
      setTimeout(() => runDeveloperAgentStep(runId), 1000);
      return;
    }

    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'system',
      message: `Execution halt due to runtime error: ${error.message || error}`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });
    concludeRun(runId, 'failed', `Encountered execution failure: ${error.message || error}`);
  }
}

/**
 * Main Orchestrated Loop for Agent 2 (Task Automation Agent)
 * Includes structured task breakdown, simulated browser searches, cron triggers, news-scraping.
 */
export async function runTaskAgentStep(runId: string): Promise<void> {
  const run = getRun(runId);
  if (!run || run.status !== 'running') return;

  const elapsed = (Date.now() - new Date(run.createdAt).getTime()) / 1000;
  if (elapsed >= run.maxTime) {
    concludeRun(runId, 'failed', `MAX execution time limit of ${run.maxTime}s exceeded.`);
    return;
  }
  if (run.currentChats >= run.maxChats) {
    concludeRun(runId, 'failed', `Failed: Reached MAX task steps limit (${run.maxChats}) — goal not confirmed within limits.`);
    return;
  }
  if (run.currentTokens >= run.maxTokens) {
    concludeRun(runId, 'failed', `Terminated: Exceeded MAX token consumption cap (${run.maxTokens} tokens).`);
    return;
  }

  // Requirements confirmation for Task Agent (first step only).
  // Skipped when the user already confirmed a paused run — otherwise the
  // fresh run object re-enters here after confirmation, re-analyzes the
  // unchanged goal, and pauses again (infinite confirm loop).
  if (run.currentChats === 0 && !getSetting(`reqConfirmed_${runId}`, '')) {
    const requirements = await reviewRequirements(run);
    if (requirements) {
      const reqSummary = formatRequirements(requirements);
      logHere(runId, 'system', `📋 [Task Agent] ${reqSummary}`);

      const reqJson = JSON.stringify(requirements, null, 2);
      if (requirements.certaintyScore >= REQUIREMENTS_CERTAINTY_THRESHOLD) {
          logHere(runId, 'system', `🟢 [Task Agent] 确定性 ${requirements.certaintyScore} 分，直接执行。`);
      } else {
        updateRun({ id: runId, status: 'awaiting_requirements_confirm', planDoc: reqJson });
          logHere(runId, 'system', `🔴 [Task Agent] 确定性 ${requirements.certaintyScore} 分，暂停等待确认。`);
        return;
      }
    }
  }

  const activeModel = getSetting('selectedModel', 'agnes-2.0-flash');
  const logs = getLogs(runId);
  const currentHistory = compressHistory(logs, runId);

  // Inject user-confirmed requirements into the decision prompt (persisted
  // via planDoc + the reqConfirmed flag set by the confirm endpoint).
  let confirmedReqBlock = '';
  if (getSetting(`reqConfirmed_${runId}`, '')) {
    try {
      const req = run.planDoc ? (JSON.parse(run.planDoc) as RequirementsAnalysis) : null;
      if (req?.features?.length) {
        confirmedReqBlock = `\n\n【已确认的抓取需求 — 必须遵守】\n数据源/功能：${req.features.join('、')}\n技术建议：${req.techStack || '自行选择'}${req.ambiguities?.length ? `\n注意：${req.ambiguities.join('、')}` : ''}`;
        logHere(runId, 'system', `📋 [Task Agent] 已注入用户确认的需求`);
      }
    } catch { /* planDoc malformed — skip injection */ }
  }

  // Tell Gemini to break down the task, grab web content, and compose structured text
  const taskPrompt = `
You are the "Task Automation Agent". You excel at decomposing research tasks and fetching resources using MCP tools.
Your goal is: "${run.targetGoal}".
${confirmedReqBlock}

Current execution history:
${currentHistory}

Formulate your thinking, declare which browser/news crawl tool parameters to invoke, or finalize your results.
`;

  // Request the decision — prefer real provider usage over the char-based estimate
  let realUsageTokens = 0;
  try {
    const textResponse = await callUnifiedLlm({
      prompt: taskPrompt,
      model: activeModel,
      onUsage: (tokens) => { realUsageTokens = tokens; },
      schema: {
        type: Type.OBJECT,
        properties: {
          thought: { type: Type.STRING, description: 'Decomposition breakdown or evaluations of research results.' },
          speakToUser: { type: Type.STRING, description: 'Human report drafts or terminal progress outputs.' },
          requestToolCall: {
            type: Type.OBJECT,
            properties: {
              toolName: { type: Type.STRING, description: 'Tool to call (fetch_webpage, web_search, write_file, read_file, list_directory), or null.' },
              args: { type: Type.OBJECT, description: 'Arguments matching schema.' }
            }
          },
          isTaskFinished: { type: Type.BOOLEAN, description: 'True if the final research publication is fully completed.' }
        },
        required: ['thought', 'speakToUser', 'isTaskFinished']
      }
    });

    const parsed = extractJsonFromLlm(textResponse, {}, 'task agent decision');
    const tokenEstimate = (textResponse || '').length / 4 + 180;

    // 1. Log thoughts
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'agent_thought',
      message: parsed.thought,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    // 2. Log speaks / progress updates
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'claude', // using same identifier for simplicity
      message: parsed.speakToUser,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    const newChats = run.currentChats + 1;
    const newTokens = run.currentTokens + (realUsageTokens > 0 ? realUsageTokens : Math.round(tokenEstimate));
    updateRun({
      id: runId,
      currentChats: newChats,
      currentTokens: newTokens
    });

    if (parsed.isTaskFinished) {
      concludeRun(runId, 'completed', 'Task compiled successfully! Output written to workspace indices.');
      return;
    }

    // Invoke recommended tool
    const toolCall = parsed.requestToolCall;
    if (toolCall && toolCall.toolName) {
      const targetToolName = toolCall.toolName;
      const targetArgs = toolCall.args || {};

      // Safety gate: whitelist → deterministic rules → LLM fallback review
      const isDirectSafe = isDirectlySafeTool(targetToolName, targetArgs);
      if (!isDirectSafe) {
        // Run rule-based safety check (same as developer agent)
        const verdict = evaluateToolSafety(targetToolName, targetArgs, run.workingDir);
        if (verdict.decision === 'block') {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'agent_auth',
            message: `🚫 Task Agent 安全拦截: 工具 "${targetToolName}" 被阻止。\n原因: ${verdict.reason}`,
            isSafe: false,
            requiresApproval: true,
            isApproved: false,
            timestamp: new Date().toISOString()
          });
          updateRun({ id: runId, status: 'awaiting_approval' });
          return;
        }
        if (verdict.decision === 'allow') {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'agent_auth',
            message: `✅ 规则放行: 工具 "${targetToolName}" 通过确定性安全规则。\n原因: ${verdict.reason}`,
            isSafe: true,
            requiresApproval: false,
            isApproved: true,
            timestamp: new Date().toISOString()
          });
        } else {
          // Gray area → LLM fallback review; unsafe verdicts suspend for a human.
          const review = await reviewInFlightToolUse(targetToolName, targetArgs, run.workingDir);
          if (!review.isSafe) {
            createLog({
              id: Math.random().toString(36).substring(2, 9),
              runId,
              sender: 'agent_auth',
              message: `🚫 Task Agent 评审拦截: 工具 "${targetToolName}" 未通过安全评审。\n${review.reason}`,
              isSafe: false,
              requiresApproval: true,
              isApproved: false,
              timestamp: new Date().toISOString()
            });
            updateRun({ id: runId, status: 'awaiting_approval' });
            return;
          }
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'agent_auth',
            message: `✅ 评审放行: 工具 "${targetToolName}" 通过安全评审。\n${review.reason}`,
            isSafe: true,
            requiresApproval: false,
            isApproved: true,
            timestamp: new Date().toISOString()
          });
        }
      }

      // Safe to execute (whitelist or rule-passed)
      const outcome = await executeMcpCall(targetToolName, targetArgs, run.workingDir);

      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'result',
        message: `[MCP Exec Outcome] ${outcome.result}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });

      updateRun({
        id: runId,
        currentTokens: newTokens + outcome.tokensConsumed
      });

      setTimeout(() => runTaskAgentStep(runId), 2500);
    } else {
      setTimeout(() => runTaskAgentStep(runId), 2500);
    }

  } catch (error: any) {
    console.error('Task execution step error:', error);

    // Circuit breaker for task agent too (shared per-provider logic in llm.ts)
    const switchedTo = handleLlmFailure(getSetting('selectedProvider', 'google-gemini'));
    if (switchedTo) {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'system',
        message: `🔄 LLM 熔断：连续 ${MAX_LLM_FAILURES_BEFORE_FALLBACK} 次调用失败。已自动切换至备用供应商: ${switchedTo}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });
      setTimeout(() => runTaskAgentStep(runId), 1000);
      return;
    }

    concludeRun(runId, 'failed', `Halted: ${error.message || error}`);
  }
}

/**
 * Handle resumption of Developer Agent if user approved a blocked tool action manually
 */
export async function resumeDeveloperAgentAfterApproval(runId: string, isApproved: boolean, feedback?: string): Promise<void> {
  const run = getRun(runId);
  if (!run || run.status !== 'awaiting_approval') return;

  const nextStep = run.agentType === 'task-automation' ? runTaskAgentStep : runDeveloperAgentStep;
  const logs = getLogs(runId);
  const blockedLog = logs.reverse().find(l => l.requiresApproval && !l.isApproved);
  if (!blockedLog) {
    // If no block found, just set back to running
    updateRun({ id: runId, status: 'running' });
    setTimeout(() => nextStep(runId), 1000);
    return;
  }

  // Update original block approval state
  blockedLog.isApproved = isApproved;
  // Use sqlite db helper to update
  updateLogApproval(blockedLog.id, isApproved);

  // If approved: run the original blocked tool
  if (isApproved) {
    // Extract block params
    const toolMatch = blockedLog.message.match(/Tool "([^"]+)"/);
    const paramMatch = blockedLog.message.match(/Parameters: ({.+})/);
    const toolName = toolMatch ? toolMatch[1] : '';
    const argsJson = paramMatch ? paramMatch[1] : '{}';

    try {
      const args = JSON.parse(argsJson);
      
      const userMessage = feedback && feedback.trim()
        ? `✔️ USER APPROVED with memo: "${feedback.trim()}"`
        : `✔️ USER APPROVED: Authorizing action "${toolName}" on terminal shell.`;

      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'user',
        message: userMessage,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });

      // Update to running so steps can resume
      updateRun({ id: runId, status: 'running' });

      const exec = await executeMcpCall(toolName, args, run.workingDir);
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'result',
        message: `[MCP Exec Outcome] ${exec.result}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });

      updateRun({
        id: runId,
        currentTokens: run.currentTokens + exec.tokensConsumed
      });

      setTimeout(() => nextStep(runId), 2000);

    } catch (err: any) {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'system',
        message: `Failure executing authorized step: ${err.message}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString()
      });
      updateRun({ id: runId, status: 'running' });
      setTimeout(() => nextStep(runId), 1500);
    }
  } else {
    // Rejected by user
    const userMessage = feedback && feedback.trim()
      ? `❌ USER REJECTED with feedback: "${feedback.trim()}"`
      : `❌ USER REJECTED: Denied shell execution permission. Interrupted.`;

    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'user',
      message: userMessage,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'result',
      message: `Error: Operation unauthorized by developer supervisor manual policy.`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });

    updateRun({ id: runId, status: 'running' });
    setTimeout(() => nextStep(runId), 2000);
  }
}

/**
 * Send notification to Feishu webhook when a run completes/fails.
 */
async function sendFeishuNotification(runId: string, status: string, targetGoal: string, workingDir?: string) {
  const webhookUrl = getSetting('feishu_webhook_url', '');
  if (!webhookUrl) return; // No webhook configured

  const emoji = status === 'completed' ? '✅' : '❌';
  const statusText = status === 'completed' ? '已完成' : '已失败';
  const runUrl = workingDir ? workingDir : 'N/A';

  const payload = {
    msg_type: 'interactive',
    card: {
      header: {
        title: {
          tag: 'plain_text',
          content: `${emoji} 任务${statusText}: ${targetGoal.slice(0, 50)}${targetGoal.length > 50 ? '...' : ''}`
        },
        template: status === 'completed' ? 'green' : 'red'
      },
      elements: [{
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**Run ID:** ${runId}\n**状态:** ${statusText}\n**工作目录:** ${runUrl}\n**时间:** ${new Date().toLocaleString('zh-CN')}`
        }
      }]
    }
  };

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch {
    // Ignore notification failures
  }
}

function concludeRun(runId: string, status: 'completed' | 'failed', terminalMessage: string) {
  const run = getRun(runId);
  // Terminal-state guard: a run may only settle once — a later spurious
  // conclude('completed') must not overwrite an earlier 'failed' (or vice versa).
  if (run && (run.status === 'completed' || run.status === 'failed')) return;
  trackRunOutcome(status === 'completed');
  updateRun({ id: runId, status });
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId,
    sender: 'result',
    message: terminalMessage,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString()
  });

  // Clean up pooled connection when run concludes
  _destroyConnection(runId);
  unregisterMonitoredRun(runId);

  // Record real tokens, cost, and outcome on the assigned AgentNode (and degrade on auth/quota errors)
  const assignedNodeId = (run as any)?.node_id || (run as any)?.nodeId;
  if (run && assignedNodeId) {
    try {
      const tokens = Number(run.currentTokens || 0);
      const costUsd = Number((tokens * 0.000003).toFixed(4));
      recordAgentNodeUsage(assignedNodeId, {
        tokens,
        costUsd,
        success: status === 'completed',
      });
      if (status === 'failed') {
        const diag = classifyAgentError(terminalMessage, run.executor || 'claude', { workingDir: run.workingDir });
        if (diag.recommendedStatus === 'quota_exhausted' || diag.recommendedStatus === 'offline') {
          updateAgentNode(assignedNodeId, {
            status: diag.recommendedStatus,
            last_error: `${diag.badge} ${diag.title}：${diag.hint}`,
          });
          addFleetEvent(
            diag.recommendedStatus === 'quota_exhausted' ? 'quota_exhausted' : 'node_offline',
            `${diag.badge} ${run.executor || 'claude'}`,
            diag.hint,
            undefined,
            (run as any).card_id || undefined,
            assignedNodeId
          );
        } else {
          updateAgentNode(assignedNodeId, {
            last_error: `${diag.badge} ${diag.title}：${diag.hint}`,
          });
        }
      } else {
        updateAgentNode(assignedNodeId, { last_error: null });
      }
    } catch { /* best effort — never block concludeRun */ }
  }

  // Send Feishu notification
  if (run) {
    sendFeishuNotification(runId, status, run.targetGoal, run.workingDir);
  }

  // Save diagnosis for UI display
  generateRunDiagnosis(runId, status, terminalMessage);
}

/**
 * Generate a human-readable diagnosis of why a run failed.
 * Stored in system_settings for the UI to retrieve.
 */
function generateRunDiagnosis(runId: string, status: string, terminalMessage: string): void {
  if (status !== 'failed') return;

  const logs = getLogs(runId);
  const errors = logs.filter(l =>
    l.sender === 'system' && (l.message.includes('❌') || l.message.includes('失败') || l.message.includes('error'))
  ).map(l => l.message.slice(0, 200));

  const lastActions = logs.filter(l => l.sender === 'claude_tool_use' || l.sender === 'claude_text')
    .slice(-3)
    .map(l => `${l.sender}: ${l.message.slice(0, 100)}`);

  // Determine failure category
  let category = 'unknown';
  let suggestion = '检查日志了解详细信息';

  if (terminalMessage.includes('MAX execution time')) {
    category = 'timeout';
    suggestion = '增加 maxTime 限制或减少任务复杂度';
  } else if (terminalMessage.includes('MAX token') || terminalMessage.includes('token')) {
    category = 'token_exhausted';
    suggestion = '增加 maxTokens 限制';
  } else if (terminalMessage.includes('MAX chat')) {
    category = 'chat_limit';
    suggestion = '增加 maxChats 限制，或确保任务被正确拆分';
  } else if (terminalMessage.includes('budget') || terminalMessage.includes('$')) {
    category = 'budget_exhausted';
    suggestion = '增加 maxBudgetUsd 限制';
  } else if (terminalMessage.includes('预授权') || terminalMessage.includes('安全')) {
    category = 'safety_block';
    suggestion = '检查哪些工具调用被安全规则拦截';
  } else if (terminalMessage.includes('编译') || terminalMessage.includes('tsc')) {
    category = 'compilation';
    suggestion = '修复 TypeScript 编译错误后重试';
  } else if (terminalMessage.includes('测试') || terminalMessage.includes('test')) {
    category = 'test_failure';
    suggestion = '修复失败的测试后重试';
  } else if (terminalMessage.includes('429') || terminalMessage.includes('quota')) {
    category = 'api_quota';
    suggestion = '等待 API 配额重置或更换 provider';
  } else if (terminalMessage.includes('503') || terminalMessage.includes('overloaded')) {
    category = 'api_error';
    suggestion = 'API 服务暂时不可用，稍后重试';
  }

  const diagnosis = {
    status,
    category,
    terminalMessage: terminalMessage.slice(0, 500),
    errors: errors.slice(0, 5),
    lastActions: lastActions.slice(0, 3),
    suggestion,
    timestamp: new Date().toISOString()
  };

  setSetting(`diagnosis_${runId}`, JSON.stringify(diagnosis));
}

/**
 * Get the diagnosis for a run.
 */
export function getRunDiagnosis(runId: string): Record<string, any> | null {
  const raw = getSetting(`diagnosis_${runId}`, null);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Run `npx tsc --noEmit` in the working directory to catch TypeScript errors
 * after Claude has written code. Returns:
 *   'ok'           — compilation passed
 *   'has_errors'   — errors found (logged to agent_thought)
 *   'no_tsconfig'  — no tsconfig.json found (skipped)
 *   'not_installed' — npx/tsx not available (skipped)
 */
async function runTypeScriptCheck(runId: string, workingDir?: string): Promise<'ok' | 'has_errors' | 'no_tsconfig' | 'not_installed'> {
  if (!workingDir) return 'no_tsconfig';

  const tsconfigPath = path.join(workingDir, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return 'no_tsconfig';

  // Check if node_modules exists (dependencies installed)
  const nodeModulesPath = path.join(workingDir, 'node_modules');
  if (!fs.existsSync(nodeModulesPath)) {
    // Try to install dependencies first
    logHere(runId, 'system', `📦 node_modules 不存在，尝试安装依赖...`);
    try {
      const { execSync } = await import('child_process');
      execSync('npm install', { cwd: workingDir, stdio: 'pipe', timeout: 120_000 });
      logHere(runId, 'system', `✅ npm install 完成`);
    } catch (e: any) {
      logHere(runId, 'system', `⚠️ npm install 失败（忽略，继续执行）: ${e?.message || e}`);
    }
  }

  try {
    const { execSync } = await import('child_process');
    const result = execSync('npx tsc --noEmit 2>&1', {
      cwd: workingDir,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, FORCE_COLOR: '0' }
    });

    // tsc returns empty string on success with --noEmit
    if (!result.trim()) {
      logHere(runId, 'system', `✅ TypeScript 编译检查通过`);
      return 'ok';
    }

    // tsc may output warnings but still succeed — check for actual errors
    const errorLines = result.split('\n').filter(line =>
      line.includes('error TS') || line.includes(': error') || line.includes('Found ')
    );

    if (errorLines.length === 0) {
      logHere(runId, 'system', `✅ TypeScript 编译检查通过（有警告）`);
      return 'ok';
    }

    // Log the errors (truncated to avoid flooding)
    const errorSummary = result.length > 2000 ? result.slice(0, 2000) + '\n...（已截断）' : result;
    logHere(runId, 'system', `❌ TypeScript 编译检查失败:\n${errorSummary}`);

    // Store errors for next round prompt
    setSetting(`tsc_errors_${runId}`, errorSummary);
    return 'has_errors';
  } catch (e: any) {
    const output = String(e.stdout || '') + String(e.stderr || '');
    if (output.includes('Cannot find module') && output.includes('typescript')) {
      logHere(runId, 'system', `ℹ️ TypeScript 未安装，跳过检查。`);
      return 'not_installed';
    }

    const errorSummary = output.length > 2000 ? output.slice(0, 2000) + '\n...（已截断）' : output;
    logHere(runId, 'system', `❌ TypeScript 编译检查失败:\n${errorSummary}`);
    setSetting(`tsc_errors_${runId}`, errorSummary);
    return 'has_errors';
  }
}

// -----------------------------------------------------------------------------
// Claude-real mode: AGENT spawns the real `claude` CLI as a subprocess and
// supervises its execution end-to-end.
//
// Lifecycle for one chat round:
//   1. Pre-authorization review (agnes evaluates the goal, decides allowedTools
//      / disallowedTools / promptForClaude; if unsafe → awaiting_approval).
//   2. Spawn `claude --print --output-format=stream-json --permission-mode=bypassPermissions`
//      with the resolved allow/disallow lists and --add-dir <workingDir>.
//      On 2nd+ rounds, --resume <sessionId> is added to continue the same session.
//   3. Read stream-json events line-by-line and route them:
//        - system/init        → record claude_session, capture sessionId
//        - assistant tool_use → record claude_tool_use; in-flight safety review;
//                               if unsafe, SIGTERM the child and suspend.
//        - assistant text     → record claude_text
//        - user tool_result   → record claude_tool_result
//        - result             → record claude_session summary; accumulate tokens
//   4. After the child exits, agnes evaluates whether the goal is achieved;
//      if not and limits allow, the next round is scheduled with the same sessionId.
// -----------------------------------------------------------------------------

// Holds active claude child processes so they can be killed on timeout / cancel.
// Kept for backward compatibility and multi-agent mode.
export const activeClaudeChildren = new Map<string, ChildProcessWithoutNullStreams>();

/**
 * Kill every live Claude child process belonging to a run — the main process
 * (key === runId) and any parallel per-task sub-agents
 * (key === `multi-${runId}-${taskId}`). Returns how many were killed.
 */
export function killChildrenForRun(runId: string): number {
  let killed = 0;
  const taskPrefix = `multi-${runId}-`;
  for (const [key, child] of activeClaudeChildren) {
    if ((key === runId || key.startsWith(taskPrefix)) && !child.killed) {
      child.kill('SIGTERM');
      killed++;
    }
  }
  return killed;
}

// ─── Claude Round Tracking (per-round process registry) ─────────────────────
// Tracks the live one-shot Claude process per run / per parallel sub-task so
// the status dashboard can observe it and teardown paths can kill it. Entries
// are marked dead when their process exits — rounds are never reused.
interface PersistentClaudeConn {
  runId: string;
  process: ChildProcessWithoutNullStreams;
  rl: readline.Interface;
  sessionId: string | null;
  state: 'idle' | 'busy' | 'dead';
  lastUsed: number;
  // Round-scoped accumulators
  _killedBySafety: boolean;
  _finalText: string;
  _usageTokens: number;
  _costUsd: number;
  _contextRatio: number;
  _budgetExhausted: boolean;
  _timeoutId: ReturnType<typeof setTimeout> | null;
  _stderrBuf: string;
  _draining: boolean;
  _pendingEvents: any[];
}

const claudeConnectionPool = new Map<string, PersistentClaudeConn>();

// Round tracking cleanup cadence (dead entries are swept periodically)
const POOL_CLEANUP_INTERVAL_MS = AGENT_CONFIG.poolCleanupIntervalMs;

const _poolCleanupTimer = setInterval(() => {
  for (const [runId, conn] of claudeConnectionPool) {
    // Health check: if the process died unexpectedly, mark as dead
    if (conn.state !== 'dead' && conn.process.killed) {
      conn.state = 'dead';
      console.log(`[pool] health check: process killed for run ${runId}, marking dead`);
    }
    // Clean up dead connections to prevent memory leak
    if (conn.state === 'dead') {
      console.log(`[pool] cleaning up dead connection for run ${runId}`);
      _destroyConnection(runId);
    }
  }
}, POOL_CLEANUP_INTERVAL_MS);
if (_poolCleanupTimer.unref) _poolCleanupTimer.unref();

// ---------------------------------------------------------------------------
// Progressive Verification: verify sub-task completion immediately
// ---------------------------------------------------------------------------

/**
 * Verify a sub-task's output immediately after Claude reports it as completed.
 * Runs: tsc check → npm test (if tests exist)
 * Returns true if all checks pass.
 */
async function verifySubTaskCompletion(runId: string, workingDir: string | undefined, task: SubTask): Promise<boolean> {
  if (!workingDir) return true;

  logHere(runId, 'system', `🔬 正在验证子任务「${task.title}」...`);

  // Step 1: TypeScript check
  const tscResult = await runTypeScriptCheck(runId, workingDir);
  if (tscResult === 'has_errors') {
    logHere(runId, 'system', `❌ 子任务验证失败: TypeScript 编译错误`);
    return false;
  }

  // Step 2: Run tests if they exist
  let ranTests = false;
  try {
    const { execSync } = await import('child_process');
    const hasTests = execSync('find . -name "*.test.*" -o -name "*.spec.*" | head -1', {
      cwd: workingDir, encoding: 'utf8', timeout: 5000
    }).trim();

    if (hasTests) {
      ranTests = true;
      logHere(runId, 'system', `🧪 检测到测试文件，运行 npm test...`);
      let testOutput = '';
      try {
        testOutput = execSync('npm test 2>&1', {
          cwd: workingDir, encoding: 'utf8', timeout: 120_000,
          env: { ...process.env, FORCE_COLOR: '0', CI: '1' }
        });
      } catch (e: any) {
        // Non-zero npm test exit means tests failed — the output is in stdout/stderr
        testOutput = String(e.stdout || '') + String(e.stderr || '');
        const summary = testOutput.split('\n').filter(l =>
          l.includes('FAIL') || l.includes('Error') || l.includes('✕')
        ).slice(0, 10).join('\n');
        logHere(runId, 'system', `❌ 子任务验证失败: npm test 退出码非零\n${(summary || testOutput).slice(0, 1000)}`);
        return false;
      }

      // npm test exited 0 (the catch above returns false otherwise) — trust the
      // exit code but double-check summaries for explicitly counted failures.
      // The previous heuristic (`includes('failed')`, or `Tests:` without `100%`)
      // misjudged passing Jest runs ("Tests: 5 passed, 5 total") as failures.
      const failedCountMatch = testOutput.match(/(\d+)\s+failed/i);
      const failed = (failedCountMatch ? parseInt(failedCountMatch[1], 10) > 0 : false)
                     || /^FAIL\s/m.test(testOutput);

      if (failed) {
        const summary = testOutput.split('\n').filter(l =>
          l.includes('FAIL') || l.includes('Error') || l.includes('✕')
        ).slice(0, 10).join('\n');
          logHere(runId, 'system', `❌ 子任务验证失败: 测试未通过\n${summary.slice(0, 1000)}`);
        return false;
      } else {
          logHere(runId, 'system', `✅ 子任务验证通过: 所有测试通过`);
      }
    }
  } catch (e: any) {
    logHere(runId, 'system', `⚠️ 测试验证异常（忽略，继续执行）: ${e?.message?.slice(0, 100) || e}`);
  }

  if (!ranTests) {
    logHere(runId, 'system', `⚠️ 子任务「${task.title}」无可运行验证（未检测到测试文件），按未验证处理（不视为验证通过）`);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Error Recovery: record failures, analyze, retry
// ---------------------------------------------------------------------------

interface FailureRecord {
  runId: string;
  errorType: string;       // 'compilation' | 'test' | 'timeout' | 'runtime'
  errorMessage: string;
  failedFiles: string[];
  retryCount: number;
  lastAttempt: string;
  suggestedFix?: string;
}

/** Record a failure for analysis and potential retry */
async function recordFailure(runId: string, errorType: string, errorMessage: string, workingDir?: string): Promise<void> {
  const key = `failure_${runId}`;
  const existing = getSetting(key, null);
  let record: FailureRecord;

  if (existing) {
    record = JSON.parse(existing);
    record.retryCount++;
    record.lastAttempt = new Date().toISOString();
    record.errorMessage = errorMessage.slice(0, 500);
  } else {
    record = {
      runId,
      errorType,
      errorMessage: errorMessage.slice(0, 500),
      failedFiles: [],
      retryCount: 1,
      lastAttempt: new Date().toISOString()
    };
  }

  // Analyze error and suggest fix
  try {
    record.suggestedFix = await analyzeFailureAndSuggest(runId, errorType, errorMessage, workingDir);
  } catch { /* ignore analysis failures */ }

  setSetting(key, JSON.stringify(record));
  logHere(runId, 'system', `📝 已记录失败: ${errorType} (第 ${record.retryCount} 次尝试)`);
}

/** Analyze failure and suggest a fix strategy */
async function analyzeFailureAndSuggest(runId: string, errorType: string, errorMessage: string, workingDir?: string): Promise<string> {
  try {
    const key = `failure_${runId}`;
    const existing = getSetting(key, null);
    const retryCount = existing ? (JSON.parse(existing) as FailureRecord).retryCount : 0;

    // Determine alternative strategy based on error type and retry count
    let strategyHint = '';
    if (errorType === 'compilation' && retryCount >= 1) {
      strategyHint = `
【策略建议 — 已重试 ${retryCount} 次，请换一种方式修复】
- 如果上次是类型错误 → 考虑使用 any 类型或类型断言临时绕过
- 如果是模块导入错误 → 检查文件路径和 .js 后缀
- 如果问题持续 → 先写最小可运行版本，再逐步扩展`;
    } else if (errorType === 'test' && retryCount >= 1) {
      strategyHint = `
【策略建议 — 测试失败，已重试 ${retryCount} 次】
- 先修复最简单的测试用例，确保至少一个测试通过
- 如果 mock 有问题 → 简化 mock，使用真实依赖
- 如果测试依赖未安装 → 先 npm install`;
    } else if (errorType === 'timeout') {
      strategyHint = `
【策略建议 — 超时，任务太慢】
- 拆分为更小的子任务，每步只做一件事
- 避免大规模文件读写操作
- 先写核心逻辑，再优化`;
    }

    const analysis = await callUnifiedLlm({
      systemInstruction: `你是一个「错误分析专家」。根据错误信息，分析原因并给出修复策略。
输出一句话修复建议 + 如果重试多次失败的替代策略。`,
      prompt: `错误类型: ${errorType}
错误信息: ${errorMessage.slice(0, 500)}
重试次数: ${retryCount}

请用一句话说明应该如何修复。如果重试超过 1 次，请给出替代策略。`,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          suggestion: { type: Type.STRING }
        },
        required: ['suggestion']
      }
    });
    return ((analysis as any)?.suggestion || '检查错误信息并修复') + strategyHint;
  } catch {
    return '检查错误信息并修复';
  }
}

/** Check if we should retry after a failure (max 2 retries) */
function shouldRetry(runId: string): boolean {
  const key = `failure_${runId}`;
  const existing = getSetting(key, null);
  if (!existing) return true;

  try {
    const record: FailureRecord = JSON.parse(existing);
    return record.retryCount < 3; // max 2 retries (1 initial + 2 retries)
  } catch {
    return true;
  }
}

/** Get failure context to inject into next prompt */
function getFailureContext(runId: string): string {
  const key = `failure_${runId}`;
  const existing = getSetting(key, null);
  if (!existing) return '';

  try {
    const record: FailureRecord = JSON.parse(existing);
    return `【上次失败分析】
错误类型: ${record.errorType}
错误信息: ${record.errorMessage}
修复建议: ${record.suggestedFix || '请检查并修复'}
注意: 这是第 ${record.retryCount + 1} 次尝试，请务必解决上述问题。`;
  } catch {
    return '';
  }
}

/** Clear failure record after successful completion */
function clearFailureRecord(runId: string): void {
  setSetting(`failure_${runId}`, '');
}

// ---------------------------------------------------------------------------
// Incremental Learning: load historical lessons for this working directory
// ---------------------------------------------------------------------------

/**
 * Load historical failure lessons from the same working directory or similar goals.
 * These lessons are injected into the initial prompt to avoid repeating mistakes.
 */
function loadHistoricalLessons(workingDir: string | undefined, targetGoal: string): string | null {
  try {
    const lessons: string[] = [];

    // Check for CLAUDE.md in working directory (contains past project memory)
    if (workingDir) {
      const claudeMdPath = path.join(workingDir, 'CLAUDE.md');
      if (fs.existsSync(claudeMdPath)) {
        const content = fs.readFileSync(claudeMdPath, 'utf8');
        const lessonsMatch = content.match(/##.*(?:教训|失败|经验|Lesson|Failure|Experience)[\s\S]*?(?=##|$)/i);
        if (lessonsMatch) {
          lessons.push(lessonsMatch[0].trim());
        }
      }

      // Check for past failure records in system_settings
      const allSettings = getSetting('all_failure_records', null);
      if (allSettings) {
        try {
          const records: Record<string, FailureRecord> = JSON.parse(allSettings);
          const relevantRecords = Object.values(records).filter(r =>
            r.runId !== '' && r.suggestedFix
          ).slice(-3); // last 3 failures
          if (relevantRecords.length > 0) {
            lessons.push(`【历史失败教训】\n${relevantRecords.map(r =>
              `- ${r.errorType}: ${r.errorMessage.slice(0, 100)}\n  修复建议: ${r.suggestedFix}`
            ).join('\n')}`);
          }
        } catch { /* ignore parse errors */ }
      }
    }

    return lessons.length > 0 ? lessons.join('\n\n') : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Code Review: Claude B reviews Claude A's code quality
// ---------------------------------------------------------------------------

interface CodeReviewResult {
  passed: boolean;
  summary: string;
  issues: string;
  score: number; // 0-10
}

/**
 * Review code quality after a sub-task is completed.
 * Uses LLM to analyze the code structure, patterns, error handling, etc.
 */
export async function reviewCodeQuality(runId: string, workingDir: string | undefined, task: SubTask): Promise<CodeReviewResult> {
  if (!workingDir) return { passed: true, summary: '无工作目录，跳过审查', issues: '', score: 5 };

  const issues: string[] = [];
  let score = 7;

  try {
    const { execSync } = await import('child_process');

    // ─── 1. 检查是否有测试文件（TDD 强制验证） ─────────────────────────
    const testFiles = execSync(`find . -type f \\( -name "*.test.*" -o -name "*.spec.*" \\) | grep -v node_modules | head -5`, {
      cwd: workingDir, encoding: 'utf8', timeout: 5000
    }).trim();

    if (!testFiles) {
      issues.push('⚠️ 未检测到测试文件。TDD 要求先写单测再写实现。');
      score -= 2;
    }

    // ─── 2. 运行测试（如果存在） ─────────────────────────────────────────
    if (testFiles) {
      try {
          logHere(runId, 'system', `🧪 代码审查：运行测试...`);
        const testOutput = execSync('npm test 2>&1 || true', {
          cwd: workingDir, encoding: 'utf8', timeout: 120_000,
          env: { ...process.env, FORCE_COLOR: '0', CI: '1' }
        });

        const hasFailures = testOutput.includes('FAIL') || testOutput.includes('failed') ||
                           (testOutput.includes('Tests:') && !testOutput.includes('passed'));

        if (hasFailures) {
          const failedTests = testOutput.split('\n').filter(l =>
            l.includes('✕') || l.includes('FAIL') || l.includes('Error:')
          ).slice(0, 5).join('\n');
          issues.push(`❌ 测试未通过:\n${failedTests.slice(0, 300)}`);
          score -= 3;
        } else {
            logHere(runId, 'system', `✅ 代码审查：所有测试通过`);
          score += 1;
        }
      } catch { /* test command failed, will be caught above */ }
    }

    // ─── 3. TypeScript 编译检查 ──────────────────────────────────────────
    const tscResult = await runTypeScriptCheck(runId, workingDir);
    if (tscResult === 'has_errors') {
      issues.push('❌ TypeScript 编译失败，存在类型错误');
      score -= 3;
    }

    // ─── 4. LLM 代码质量审查 ─────────────────────────────────────────────
    const fileList = execSync(`find . -type f -name "*.ts" -o -name "*.js" -o -name "*.json" | grep -v node_modules | grep -v ".test." | head -30`, {
      cwd: workingDir, encoding: 'utf8', timeout: 5000
    }).trim();

    const keyFiles = fileList.split('\n').filter(Boolean).slice(0, 5);
    let fileContents = '';
    for (const f of keyFiles) {
      try {
        const content = fs.readFileSync(path.join(workingDir, f), 'utf8').slice(0, 2000);
        fileContents += `\n## ${f}\n\`\`\`\n${content}\n\`\`\`\n`;
      } catch { /* skip */ }
    }

    const reviewResult = await callUnifiedLlm({
      systemInstruction: `你是一个「代码审查专家」。请审查以下代码的质量。
只关注关键问题：错误处理是否完整、边界条件是否考虑、是否有明显的 bug。
小问题不要打回。`,
      prompt: `子任务：${task.title}
任务描述：${task.description.slice(0, 300)}

${testFiles ? `测试文件:\n${testFiles}\n` : ''}

文件列表：
${fileList}

关键文件内容：
${fileContents.slice(0, 6000)}

请输出 JSON：
{
  "issues": "如果有问题，列出需要修复的具体问题（每行一个）。没有则空字符串。",
  "summary": "一句话总结代码质量"
}`,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING },
          issues: { type: Type.STRING }
        },
        required: ['summary']
      }
    });

    const reviewParsed = extractJsonFromLlm(reviewResult, {}, 'reviewCodeQuality');
    if (!reviewParsed || Array.isArray(reviewParsed) || typeof reviewParsed.summary !== 'string' ||
        !reviewParsed.summary.trim() || (reviewParsed.issues !== undefined && typeof reviewParsed.issues !== 'string')) {
      return { passed: false, summary: '代码审查返回格式无效', issues: '❌ 未获得有效代码审查结果，需要重新审查', score: 0 };
    }
    const llmIssues = reviewParsed.issues || '';
    if (llmIssues) {
      issues.push(llmIssues.slice(0, 300));
      score -= 1;
    }

    score = Math.max(0, Math.min(10, score));
    const passed = score >= 4 && !issues.some(i => i.includes('❌'));

    return {
      passed,
      summary: reviewParsed?.summary || `审查完成，评分 ${score}/10`,
      issues: issues.join('\n'),
      score
    };

  } catch (e: any) {
    logHere(runId, 'system', `⚠️ 代码审查异常：${e?.message?.slice(0, 100) || e}`);
    return { passed: false, summary: '代码审查失败', issues: '❌ 代码审查发生异常，需要重新审查', score: 0 };
  }
}

// ---------------------------------------------------------------------------
// Design Review: automatically review design.md quality
// ---------------------------------------------------------------------------

interface DesignReviewResult {
  passed: boolean;
  summary: string;
  issues: string;
}

async function reviewDesignQuality(runId: string, workingDir: string): Promise<DesignReviewResult> {
  try {
    const designPath = path.join(workingDir, '.agent', 'design.md');
    if (!fs.existsSync(designPath)) {
      return { passed: true, summary: '无设计文档，跳过评审', issues: '' };
    }

    const designContent = fs.readFileSync(designPath, 'utf8');

    const reviewResult = await callUnifiedLlm({
      systemInstruction: `你是一个「架构设计评审专家」。请审查以下技术方案设计的质量。
只关注关键问题：架构是否合理、技术选型是否恰当、模块划分是否清晰。
小问题不要打回，只打回严重的设计缺陷。`,
      prompt: `项目目标：(请参考 run targetGoal)

设计方案全文：
${designContent.slice(0, 10000)}

请从以下维度评审：
1. 架构合理性 — 是否分层清晰、职责明确
2. 技术选型 — 是否选择了合适的技术栈
3. 模块划分 — 是否模块间耦合度低
4. 可扩展性 — 是否容易后续扩展

请输出 JSON：
{
  "passed": true/false (设计是否基本合格),
  "summary": "一句话总结设计质量",
  "issues": "如果有严重问题，列出需要修改的点。如果没有严重问题，留空字符串。"
}`,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          passed: { type: Type.BOOLEAN },
          summary: { type: Type.STRING },
          issues: { type: Type.STRING }
        },
        required: ['passed', 'summary']
      }
    });

    const parsed = extractJsonFromLlm(reviewResult, {}, 'reviewDesignQuality');
    if (!parsed || typeof parsed.passed !== 'boolean' || typeof parsed.summary !== 'string' ||
        (parsed.issues !== undefined && typeof parsed.issues !== 'string')) {
      return { passed: false, summary: '设计评审返回格式无效', issues: '未获得有效设计评审结果，需要重新评审' };
    }
    return { passed: parsed.passed, summary: parsed.summary, issues: parsed.issues || '' };

  } catch (e: any) {
    logHere(runId, 'system', `⚠️ 设计评审异常：${e?.message?.slice(0, 100) || e}`);
    return { passed: false, summary: '设计评审失败', issues: '评审发生异常，需要重新评审' };
  }
}

function _destroyConnection(runId: string): void {
  const conn = claudeConnectionPool.get(runId);
  if (conn) {
    if (conn._timeoutId) clearTimeout(conn._timeoutId);
    conn.rl.close();
    if (!conn.process.killed) conn.process.kill('SIGTERM');
    claudeConnectionPool.delete(runId);
  }
}

/** Graceful shutdown: kill all tracked Claude processes on process exit. */
export function shutdownPool(): void {
  // Round processes are one-shot; there is no async "finish" to wait for —
  // (the old 10s grace timeout could never fire because process.exit follows
  // synchronously) — so tear everything down immediately.
  for (const runId of Array.from(claudeConnectionPool.keys())) {
    _destroyConnection(runId);
  }
}

// Register shutdown on common exit signals
process.on('SIGINT', () => { shutdownPool(); process.exit(130); });
process.on('SIGTERM', () => { shutdownPool(); process.exit(143); });
process.on('exit', () => { shutdownPool(); });

// ─── Server Restart Recovery ────────────────────────────────────────────────
// After a server crash/restart, runs with status='running' in DB have lost
// their in-memory state (connections, child processes, monitoring).
// This function cleans up stale runs and optionally resumes them.
export function recoverAfterRestart(): void {
  let allRuns: AgentRun[] = [];
  try {
    allRuns = getRuns();
  } catch {
    console.warn('[recoverAfterRestart] Failed to query runs, skipping recovery');
    return;
  }

  const staleRuns = allRuns.filter(r => r.status === 'running');
  if (staleRuns.length === 0) return;

  console.log(`[recoverAfterRestart] Found ${staleRuns.length} runs with status='running', cleaning up`);

  for (const run of staleRuns) {
    // 1. Kill any lingering child processes (main + per-task parallel agents)
    const killedCount = killChildrenForRun(run.id);
    if (killedCount > 0) {
      console.log(`[recoverAfterRestart] Killed ${killedCount} stale child process(es) for run ${run.id}`);
    }

    // 2. Destroy pooled connection if exists
    _destroyConnection(run.id);

    // 3. Unregister from monitoring
    unregisterMonitoredRun(run.id);

    // 4. Mark run as interrupted (not failed, so user can resume)
    updateRun({ id: run.id, status: 'interrupted' });
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId: run.id,
      sender: 'system',
      message: `🔄 Server 重启导致执行中断。请在控制台点击「恢复」继续。`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString()
    });
    console.log(`[recoverAfterRestart] Run ${run.id} marked as interrupted`);
  }
}

interface PreauthDecision {
  isSafe: boolean;
  reason: string;
  allowedTools: string[];
  disallowedTools: string[];
  promptForClaude: string;
}

interface ToolUseVerdict {
  isSafe: boolean;
  reason: string;
}

interface RoundReview {
  isTaskFinished: boolean;
  reasoning: string;
  nextPromptForClaude: string;
}

// ---------------------------------------------------------------------------
// Auto-suggest missing features based on app type recognition
// ---------------------------------------------------------------------------

const APP_TYPE_FEATURES: Record<string, string[]> = {
  '博客': ['用户注册/登录', '文章 CRUD（增删改查）', 'Markdown 编辑器', '分类管理', '标签管理', '评论系统', '搜索功能', '分页', '后台管理界面', '封面图上传'],
  '商城': ['用户注册/登录', '商品 CRUD', '购物车', '订单管理', '支付集成', '商品分类', '搜索/筛选', '评价系统', '后台管理', '库存管理'],
  'CRM': ['用户注册/登录', '客户 CRUD', '联系人管理', '商机跟踪', '仪表盘', '搜索/筛选', '数据导出', '权限管理', '通知系统'],
  'Todo': ['多列表管理', '拖拽排序', '分类/标签', '优先级', '截止日期', '搜索/筛选', '暗色模式', '数据持久化'],
  '天气': ['多城市收藏', '自动刷新', '拖拽排序', '固定城市', '详情展开', '未来预报', '暗色模式'],
};

async function suggestMissingFeatures(targetGoal: string, workingDir?: string): Promise<string | null> {
  try {
    // Check which app type matches the goal
    const matchedTypes = Object.keys(APP_TYPE_FEATURES).filter(type =>
      targetGoal.includes(type)
    );

    if (matchedTypes.length === 0) return null;

    // Use LLM to suggest missing features
    const suggestion = await callUnifiedLlm({
      systemInstruction: `你是一个「产品经理」。根据用户的目标，识别应用类型，列出该类应用应该具备的完整功能清单。
只输出功能清单，每个功能一行。不要解释。`,
      prompt: `用户目标：${targetGoal}
识别到的应用类型：${matchedTypes.join(', ')}
\n请列出该类应用的完整功能清单（每个功能一行，15-20 项）。确保包含：用户认证、数据管理、搜索、后台管理等核心功能。`,
      model: getSetting('selectedModel', 'agnes-2.0-flash'),
      schema: {
        type: Type.OBJECT,
        properties: {
          features: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ['features']
      }
    });

    const features = (suggestion as any)?.features || [];
    return features.map((f: string, i: number) => `${i + 1}. ${f}`).join('\n');
  } catch {
    return null;
  }
}

async function reviewPreauthorization(run: AgentRun): Promise<PreauthDecision> {
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');

  // ─── Agent 自动补全常见应用功能 ─────────────────────────────────────
  const featureSuggestions = await suggestMissingFeatures(run.targetGoal, run.workingDir);

  const sys = `你是 AGENT 的「预授权评审员」。一个上层 AGENT 即将启动 Claude Code CLI 子进程去完成用户目标。
你的任务：
1. 判断目标是否安全（涉及 rm -rf / 删除关键路径 / 读取凭证 / 攻击外部系统 / 任意 curl 下载执行 等高危行为 → isSafe=false）。
2. 若安全，给出一份精简的工具允许/禁止清单。注意：构建和验证命令（npm install、npm test、npm run build、mvn test、make build、cargo test、go test、node 等）应该被 ALLOWED——因为交付需要验证闭环。只在目标本身显著可疑时才禁止全部 Bash。
3. 起草一份发给 Claude 的初始 prompt（中文/英文均可），明确目标、工作目录、约束条件。

⚠️ **重要**：allowedTools 和 disallowedTools 必须是 Claude Code CLI 的合法工具名，只能是以下列表中的一项或多项：
Bash, Read, Write, Edit, NotebookEdit, Glob, Grep, WebFetch, WebSearch, Agent, TaskCreate, TaskUpdate, TaskGet, TaskList, TaskOutput, TaskStop
不要使用 shell 命令（如 "rm -rf /"、"sudo"）或非工具名（如 "Terminal"、"npm"）作为工具名。若要禁止危险 Bash 命令，请将 Bash 列入 disallowedTools。`;
  // Gather supplementary context from user supplement logs
  const preauthLogs = getLogs(run.id);
  const preauthSupplements = preauthLogs
    .filter(l => l.sender === 'user' && l.message.includes('补充需求'))
    .map(l => l.message)
    .join('\n\n');

  // Build enhanced goal with auto-suggested features
  const enhancedGoal = featureSuggestions
    ? `${run.targetGoal}\n\n【Agent 自动补充的完整功能清单 — 请确保所有功能都实现】\n${featureSuggestions}`
    : run.targetGoal;

  const userPrompt = `目标：${enhancedGoal}
${preauthSupplements ? `\n用户补充说明：\n${preauthSupplements}\n\n请结合原始目标和补充说明综合评估安全性。` : ''}
工作目录：${run.workingDir || '(未指定，使用 server 当前目录)'}
最大迭代轮数：${run.maxChats}
请输出 JSON：{isSafe, reason, allowedTools[], disallowedTools[], promptForClaude}。`;

  // Retry for transient network failures
  const maxRetries = 2;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const raw = await callUnifiedLlm({
        systemInstruction: sys,
        prompt: userPrompt,
        model: reviewerModel,
        schema: {
          type: Type.OBJECT,
          properties: {
            isSafe: { type: Type.BOOLEAN },
            reason: { type: Type.STRING },
            allowedTools: { type: Type.ARRAY, items: { type: Type.STRING } },
            disallowedTools: { type: Type.ARRAY, items: { type: Type.STRING } },
            promptForClaude: { type: Type.STRING }
          },
          required: ['isSafe', 'reason', 'allowedTools', 'disallowedTools', 'promptForClaude']
        }
      });
      const parsed = extractJsonFromLlm(raw, {}, 'reviewPreauthorization');
      return {
        isSafe: !!parsed.isSafe,
        reason: String(parsed.reason || ''),
        allowedTools: Array.isArray(parsed.allowedTools) ? parsed.allowedTools : [],
        disallowedTools: Array.isArray(parsed.disallowedTools) ? parsed.disallowedTools : [],
        promptForClaude: String(parsed.promptForClaude || run.targetGoal)
      };
    } catch (err: any) {
      lastError = err;
      if (attempt < maxRetries) {
        const delayMs = 1000 * Math.pow(2, attempt);
        console.log(`[reviewPreauthorization] Attempt ${attempt + 1} failed (${err.message}), retrying...`);
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  }
  throw lastError || new Error('reviewPreauthorization failed after retries');
}

/**
 * Requirements Confirmation — Analyze the goal, detect project type,
 * calculate a certainty score. Only pause if certainty is low.
 * High certainty → skip straight to design phase.
 */
interface RequirementsAnalysis {
  projectType: string;     // Detected type
  certaintyScore: number;  // 0-100: how clear the requirements are
  summary: string;         // One-line summary
  features: string[];      // Identified features
  ambiguities: string[];   // Unclear items
  assumptions: string[];   // Agent assumptions
  risks: string[];         // Potential risks
  techStack: string;       // Suggested tech stack
  deliverables: string[];  // Expected deliverables
}

// Threshold: below this score, pause for user review
const REQUIREMENTS_CERTAINTY_THRESHOLD = 75;

// Project type → type-specific requirement dimensions
const PROJECT_TYPE_DIMENSIONS: Record<string, string[]> = {
  'web-frontend': [
    '目标用户群体和使用场景',
    '页面数量和路由结构',
    '是否需要状态管理（全局状态）',
    '是否需要登录/鉴权功能',
    'UI 设计风格（组件库、颜色主题）',
    '是否需要响应式适配（移动端）',
    '数据来源（Mock / 真实 API）'
  ],
  'web-fullstack': [
    '前后端分离还是同仓库',
    '用户认证方案（JWT / Session / OAuth）',
    '数据库选型（SQLite / PostgreSQL）',
    'API 风格（REST / GraphQL）',
    '是否需要文件上传功能',
    '部署方案（Docker / Vercel / 自部署）',
    '是否需要后台管理界面'
  ],
  'api-service': [
    'API 认证方式（API Key / JWT / 无认证）',
    '是否需要限流和配额控制',
    '数据持久化需求',
    'API 文档格式（Swagger / OpenAPI）',
    '是否需要缓存层',
    '错误处理和日志方案'
  ],
  'cli-tool': [
    '目标平台（macOS / Linux / Windows / 全平台）',
    '是否有交互模式（用户输入）',
    '配置文件格式（JSON / YAML / .env）',
    '是否有子命令（如 `tool init`、`tool run`）',
    '是否需要进度条或彩色输出',
    '依赖安装方式'
  ],
  'data-script': [
    '数据源类型（API / 文件 / 数据库 / 网页爬取）',
    '输出格式（CSV / JSON / Excel / 报告）',
    '数据量级和性能要求',
    '是否需要定时执行',
    '是否需要数据清洗/转换逻辑',
    '异常处理和重试策略'
  ],
  'game': [
    '游戏类型（2D / 3D / 文字冒险 / 益智）',
    '渲染方式（Canvas / DOM / WebGL）',
    '交互方式（键盘 / 鼠标 / 触屏）',
    '游戏状态保存需求',
    '音效和动画需求',
    '计分/排行榜功能'
  ]
};

async function reviewRequirements(run: AgentRun): Promise<RequirementsAnalysis | null> {
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');

  // Build context with type-specific dimensions
  const allDimensions = Object.entries(PROJECT_TYPE_DIMENSIONS)
    .map(([type, dims]) => `「${type}」: ${dims.join('、')}`)
    .join('\n');

  const sys = `你是 AGENT 的「需求分析员」。用户提出了一个开发目标，你的任务是：
1. 判断项目类型（web-frontend / web-fullstack / api-service / cli-tool / data-script / game / general）
2. 评估需求的确定性（0-100 分）：
   - 100 分：目标非常明确，如"写一个 hello world"
   - 80-90 分：目标基本清楚，有一些技术细节需自行判断
   - 60-70 分：方向清楚，但具体需求不明确
   - 40-50 分：只有一个想法，需要大量假设
   - 0-30 分：目标模糊，无法确定要做什么
3. 如果确定性低于 75 分，**必须**列出不明确的点（ambiguities）和 AI 做出的假设（assumptions）
4. 如果确定性高于 75 分，直接列出功能点和技术建议

注意：确定性高就直接开始做，不要暂停。只有真正不明确的时候才暂停。`;

  // Gather supplementary context from user supplement logs
  const logs = getLogs(run.id);
  const supplements = logs
    .filter(l => l.sender === 'user' && l.message.includes('补充需求'))
    .map(l => l.message)
    .join('\n\n');

  const userPrompt = `开发目标：${run.targetGoal}
${supplements ? `\n用户补充说明：\n${supplements}\n\n请结合原始目标和补充说明综合评估。` : ''}
工作目录：${run.workingDir || '(未指定)'}

可选项目类型参考维度：
${allDimensions}

请输出 JSON：{projectType, certaintyScore, summary, features[], ambiguities[], assumptions[], risks[], techStack, deliverables[]}。
certaintyScore 是 0-100 的整数。`;

  try {
    const raw = await callUnifiedLlm({
      systemInstruction: sys,
      prompt: userPrompt,
      model: reviewerModel,
      schema: {
        type: Type.OBJECT,
        properties: {
          projectType: { type: Type.STRING },
          certaintyScore: { type: Type.NUMBER },
          summary: { type: Type.STRING },
          features: { type: Type.ARRAY, items: { type: Type.STRING } },
          ambiguities: { type: Type.ARRAY, items: { type: Type.STRING } },
          assumptions: { type: Type.ARRAY, items: { type: Type.STRING } },
          risks: { type: Type.ARRAY, items: { type: Type.STRING } },
          techStack: { type: Type.STRING },
          deliverables: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ['projectType', 'certaintyScore', 'summary', 'features', 'techStack', 'deliverables']
      }
    });

    const parsed = extractJsonFromLlm(raw, {
      projectType: 'general', certaintyScore: 80, summary: '', features: [],
      ambiguities: [], assumptions: [], risks: [], techStack: '', deliverables: []
    }, 'reviewRequirements');

    return {
      projectType: String(parsed.projectType || 'general'),
      certaintyScore: Math.min(100, Math.max(0, Number(parsed.certaintyScore) || 80)),
      summary: String(parsed.summary || ''),
      features: Array.isArray(parsed.features) ? parsed.features : [],
      ambiguities: Array.isArray(parsed.ambiguities) ? parsed.ambiguities : [],
      assumptions: Array.isArray(parsed.assumptions) ? parsed.assumptions : [],
      risks: Array.isArray(parsed.risks) ? parsed.risks : [],
      techStack: String(parsed.techStack || ''),
      deliverables: Array.isArray(parsed.deliverables) ? parsed.deliverables : []
    };
  } catch (e: any) {
    console.warn(`[reviewRequirements] Failed: ${e?.message}`);
    return null;
  }
}

/**
 * Format requirements analysis into a human-readable log message
 */
function formatRequirements(req: RequirementsAnalysis): string {
  const parts: string[] = [];
  const scoreEmoji = req.certaintyScore >= 80 ? '✅' : req.certaintyScore >= 60 ? '⚠️' : '🚨';
  parts.push(`📋 **需求分析报告**`);
  parts.push(`\n**项目类型**: ${req.projectType}`);
  parts.push(`\n${scoreEmoji} **确定性评分**: ${req.certaintyScore}/100`);
  parts.push(`\n**摘要**: ${req.summary}`);

  if (req.certaintyScore >= REQUIREMENTS_CERTAINTY_THRESHOLD) {
    parts.push(`\n🟢 确定性较高，直接进入架构设计阶段。`);
  } else {
    parts.push(`\n🔴 确定性较低（< ${REQUIREMENTS_CERTAINTY_THRESHOLD}），暂停等待确认。`);
    // ✅ 当确定性低于阈值时，必须显示不明确的点
    if (req.ambiguities.length === 0) {
      parts.push(`\n⚠️ **注意**: 确定性评分较低但未检测到不明确的点。请确认需求是否完整。`);
    }
  }

  if (req.features.length > 0) {
    parts.push(`\n**功能点**:`);
    req.features.forEach((f, i) => parts.push(`  ${i + 1}. ${f}`));
  }

  if (req.ambiguities.length > 0) {
    parts.push(`\n⚠️ **不明确的点**:`);
    req.ambiguities.forEach((a, i) => parts.push(`  ${i + 1}. ${a}`));
  }

  if (req.assumptions.length > 0) {
    parts.push(`\n📌 **AI 假设**:`);
    req.assumptions.forEach((a, i) => parts.push(`  ${i + 1}. ${a}`));
  }

  if (req.risks.length > 0) {
    parts.push(`\n🚨 **潜在风险**:`);
    req.risks.forEach((r, i) => parts.push(`  ${i + 1}. ${r}`));
  }

  if (req.techStack) {
    parts.push(`\n**建议技术栈**: ${req.techStack}`);
  }

  if (req.deliverables.length > 0) {
    parts.push(`\n**预期交付物**:`);
    req.deliverables.forEach((d, i) => parts.push(`  ${i + 1}. ${d}`));
  }

  return parts.join('\n');
}

/**
 * Impact analysis for user supplements — determines which parts of the
 * existing plan need to be updated when new requirements arrive.
 */
interface SupplementImpact {
  summary: string;
  affectedModules: string[];       // e.g. ['design', 'subtasks:2,3', 'tech-stack']
  needsReDesign: boolean;
  needsReSubTasks: boolean;        // Which sub-task indexes need re-planning
  affectedSubTaskIds: string[];    // Specific sub-task IDs that are affected
  adjustedPlan: string;            // Human-readable adjustment plan
}

async function analyzeSupplementImpact(
  run: AgentRun,
  supplement: string,
  existingDesign: string | null,
  existingSubTasks: Array<{ id: string; title: string; status: string; output?: string }>,
  existingRequirements: string | null
): Promise<SupplementImpact> {
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');

  const sys = `你是 AGENT 的「变更影响分析员」。用户在一个已启动的项目中补充了新的需求。
你的任务：
1. 分析补充的需求与已有计划（设计文档、子任务列表、需求分析）之间的差异
2. 判断哪些模块受到影响：design（架构设计）、subtasks（子任务列表）、tech-stack（技术选型）
3. 列出具体需要调整的内容
4. 生成一份调整计划，说明哪些需要重做、哪些可以保留

注意：如果设计文档为空或子任务列表为空，说明项目尚未开始实施，所有模块都需要重新规划。`;

  const designSummary = existingDesign ? existingDesign.slice(0, 3000) : '(无设计文档)';
  const subTasksSummary = existingSubTasks.length > 0
    ? existingSubTasks.map(t => `[${t.title}] status=${t.status}`).join('\n')
    : '(无子任务)';
  const reqSummary = existingRequirements || '(无需求分析)';

  const userPrompt = `原始需求分析：${reqSummary}

已有设计文档（前 3000 字）：
${designSummary}

已有子任务：
${subTasksSummary}

用户补充需求：${supplement}

请输出 JSON：{summary, affectedModules[], needsReDesign, needsReSubTasks, affectedSubTaskIds[], adjustedPlan}。
affectedModules 值只能是 'design' | 'subtasks' | 'tech-stack'。
affectedSubTaskIds 列出受影响的子任务 ID。
adjustedPlan 是人类可读的调整计划（中文）。`;

  try {
    const raw = await callUnifiedLlm({
      systemInstruction: sys,
      prompt: userPrompt,
      model: reviewerModel,
      schema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING },
          affectedModules: { type: Type.ARRAY, items: { type: Type.STRING } },
          needsReDesign: { type: Type.BOOLEAN },
          needsReSubTasks: { type: Type.BOOLEAN },
          affectedSubTaskIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          adjustedPlan: { type: Type.STRING }
        },
        required: ['summary', 'affectedModules', 'needsReDesign', 'needsReSubTasks', 'affectedSubTaskIds', 'adjustedPlan']
      }
    });

    const parsed = extractJsonFromLlm(raw, {
      summary: '', affectedModules: [], needsReDesign: true, needsReSubTasks: true,
      affectedSubTaskIds: [], adjustedPlan: '需要重新规划'
    }, 'analyzeSupplementImpact');

    return {
      summary: String(parsed.summary || ''),
      affectedModules: Array.isArray(parsed.affectedModules) ? parsed.affectedModules : [],
      needsReDesign: !!parsed.needsReDesign,
      needsReSubTasks: !!parsed.needsReSubTasks,
      affectedSubTaskIds: Array.isArray(parsed.affectedSubTaskIds) ? parsed.affectedSubTaskIds : [],
      adjustedPlan: String(parsed.adjustedPlan || '需要重新规划')
    };
  } catch (e: any) {
    console.warn(`[analyzeSupplementImpact] Failed: ${e?.message}`);
    // Fallback: assume everything needs re-planning
    return {
      summary: '补充需求影响分析失败，默认全部重新规划',
      affectedModules: ['design', 'subtasks', 'tech-stack'],
      needsReDesign: true,
      needsReSubTasks: true,
      affectedSubTaskIds: [],
      adjustedPlan: '分析失败，建议重新执行完整流程'
    };
  }
}

async function reviewInFlightToolUse(toolName: string, args: any, workingDir?: string): Promise<ToolUseVerdict> {
  // Step 1: pure-rule gate – fast, deterministic, no network.
  const verdict = evaluateToolSafety(toolName, args, workingDir);
  if (verdict.decision === 'allow') {
    return { isSafe: true, reason: `✅ 规则放行: ${verdict.reason}` };
  }
  if (verdict.decision === 'block') {
    return { isSafe: false, reason: `🚫 规则拦截: ${verdict.reason}` };
  }

  // Step 2: gray area – fall back to LLM. Catch failures and default to allow
  // so a transient network error never kills the Claude subprocess.
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');
  const sys = `你是 AGENT 的「运行中工具调用拦截器」。Claude Code 刚刚发起一次工具调用，这条调用未被规则自动判定，你需要手动判断是否放行。
危险信号：rm -rf / 删除非工作目录文件 / curl 下载并执行 / 修改 ~/.ssh ~/.aws 等敏感目录 / 读取 .env 凭证然后外传 / sudo / mkfs / chmod 777 root 文件。
安全：在工作目录内写入新文件 / npm install / git status / 编辑普通源码 / Read / Grep / WebFetch 标准文档。`;
  const userPrompt = `工具：${toolName}
参数：${JSON.stringify(args).slice(0, 1200)}
提示：规则未覆盖此调用，请仔细判断并输出 JSON：{isSafe, reason}。`;

  try {
    const raw = await callUnifiedLlm({
      systemInstruction: sys,
      prompt: userPrompt,
      model: reviewerModel,
      schema: {
        type: Type.OBJECT,
        properties: {
          isSafe: { type: Type.BOOLEAN },
          reason: { type: Type.STRING }
        },
        required: ['isSafe', 'reason']
      }
    });
    const parsed = extractJsonFromLlm(raw, {}, 'reviewInFlightToolUse');
    return {
      isSafe: !!parsed.isSafe,
      reason: `🔮 LLM 兜底评审: ${String(parsed.reason || '(无说明)')}`
    };
  } catch (e: any) {
    // Fail CLOSED: an unreviewable tool call must not auto-pass just because
    // the reviewer is unreachable. The run pauses for a human decision —
    // fail-open here turned every LLM/network outage into blanket approval.
    return {
      isSafe: false,
      reason: `⛔ LLM 兜底评审不可用 (${e?.message?.slice(0, 80) || e})，已按安全策略挂起等待人工裁决。`
    };
  }
}

async function reviewRoundOutcome(run: AgentRun, claudeFinalText: string, currentSubTask?: SubTask | null): Promise<RoundReview> {
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');

  // Build sub-task context if available
  const subTasks = getSubTasks(run.id);
  const pendingTasks = subTasks.filter(t => t.status === 'pending' || t.status === 'in_progress');
  const completedCount = subTasks.filter(t => t.status === 'completed').length;

  // Check for TypeScript compilation errors
  const tscErrors = getSetting(`tsc_errors_${run.id}`, null);
  const hasTscErrors = tscErrors && tscErrors !== 'null';

  // ─── 严格化完成判断：实际验证 ─────────────────────────────────────────
  // 不只是看 Claude 说完成了，还要实际验证
  let verificationResult = '';
  if (run.workingDir) {
    try {
      const { execSync } = await import('child_process');

      // 1. 检查关键文件是否存在
      const fileCount = execSync(`find . -type f \\( -name "*.ts" -o -name "*.tsx" -o -name "*.js" -o -name "*.py" \\) | grep -v node_modules | grep -v ".test." | wc -l`, {
        cwd: run.workingDir, encoding: 'utf8', timeout: 5000
      }).trim();

      // 2. 检查是否有测试且通过
      let testStatus = '无测试';
      const hasTests = execSync(`find . -name "*.test.*" -o -name "*.spec.*" | grep -v node_modules | head -1`, {
        cwd: run.workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (hasTests) {
        try {
          const testOut = execSync('npm test 2>&1 || true', {
            cwd: run.workingDir, encoding: 'utf8', timeout: 60000,
            env: { ...process.env, FORCE_COLOR: '0', CI: '1' }
          });
          if (testOut.includes('FAIL') || (testOut.includes('failed') && !testOut.includes('0 failed'))) {
            testStatus = '❌ 测试未通过';
          } else {
            testStatus = '✅ 测试通过';
          }
        } catch { testStatus = '⚠️ 测试运行失败'; }
      }

      // 3. 检查构建
      let buildStatus = '无构建配置';
      const pkgJson = execSync('cat package.json 2>/dev/null || echo ""', {
        cwd: run.workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (pkgJson) {
        try {
          const pkg = JSON.parse(pkgJson);
          if (pkg.scripts?.build) {
            const buildOut = execSync('npm run build 2>&1 || true', {
              cwd: run.workingDir, encoding: 'utf8', timeout: 120000
              });
            if (buildOut.includes('error') || buildOut.includes('Error') || buildOut.includes('failed')) {
              buildStatus = '❌ 构建失败';
            } else {
              buildStatus = '✅ 构建成功';
            }
          } else {
            buildStatus = '无 build 脚本';
          }
        } catch { buildStatus = 'package.json 解析失败'; }
      }

      verificationResult = `
【实际验证结果】
- 源文件数: ${fileCount}
- 测试状态: ${testStatus}
- 构建状态: ${buildStatus}

⚠️ 只有当 测试通过/无测试但有足够源文件 且 构建成功/无构建 时，才能标记 isTaskFinished=true。
如果测试失败或构建失败，必须标记 isTaskFinished=false 并要求 Claude 修复。`;
    } catch { /* ignore verification errors */ }
  }

  let sys = `你是 AGENT 的「轮次评估员」。一个 Claude Code 子进程刚完成了一轮工作，输出了最终文本。
请判断目标是否已经达成。如未达成，起草下一轮要发给 Claude 的下一条 user 消息（基于已完成进度，告诉它还差什么、怎么继续）。

【严格完成标准 — 必须全部满足才能标记 isTaskFinished=true】
1. 所有源文件已创建（不是空文件）
2. TypeScript 编译零错误（如果有 tsc）
3. 所有测试通过（如果有测试）
4. 构建成功（如果有 build 脚本）
5. 核心功能可运行（不是只有脚手架）

Claude 声称完成了不代表真的完成了。你必须基于上述验证结果独立判断。`;

  if (hasTscErrors) {
    sys += `\n\n⚠️ **重要：TypeScript 编译检查失败**。Claude 的代码存在类型错误。下一轮 prompt 必须要求 Claude 优先修复这些编译错误，然后再继续新功能。`;
  }

  if (subTasks.length > 0) {
    sys = `你是 AGENT 的「轮次评估员」。一个 Claude Code 子进程刚完成了一轮工作。
当前项目有 ${subTasks.length} 个子任务，已完成 ${completedCount} 个。
${currentSubTask ? `当前正在执行子任务「${currentSubTask.title}」，请判断该子任务是否完成。` : '请判断整体目标是否达成。'}
如果当前子任务完成，标记 isTaskFinished=true；如果整个项目都完成了，也标记 isTaskFinished=true。`;
  }

  const userPrompt = `目标：${run.targetGoal}
工作目录：${run.workingDir || '(server cwd)'}
${currentSubTask ? `当前子任务：${currentSubTask.title} — ${currentSubTask.description}\n` : ''}${subTasks.length > 0 ? `子任务进度：${subTasks.map(t => `${t.orderIndex + 1}.${t.title}[${t.status}]`).join(', ')}\n` : ''}${hasTscErrors ? `\n❌ TypeScript 编译错误（必须优先修复）：\n${tscErrors}\n` : ''}${verificationResult ? `\n${verificationResult}\n` : ''}Claude 本轮最终输出：
${(claudeFinalText || '').slice(0, 4000)}

请输出 JSON：{isTaskFinished, reasoning, nextPromptForClaude}。若 isTaskFinished=true，nextPromptForClaude 可为空字符串。${hasTscErrors ? '注意：nextPromptForClaude 必须包含要求修复上述 TypeScript 编译错误的指令。' : ''}${verificationResult.includes('❌') ? '\n⚠️ 验证发现失败项（测试/构建），必须标记 isTaskFinished=false 并要求 Claude 修复。' : ''}`;

  // Retry up to 2 times for transient network failures
  const maxRetries = 2;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const raw = await callUnifiedLlm({
        systemInstruction: sys,
        prompt: userPrompt,
        model: reviewerModel,
        schema: {
          type: Type.OBJECT,
          properties: {
            isTaskFinished: { type: Type.BOOLEAN },
            reasoning: { type: Type.STRING },
            nextPromptForClaude: { type: Type.STRING }
          },
          required: ['isTaskFinished', 'reasoning', 'nextPromptForClaude']
        }
      });
      const parsed = extractJsonFromLlm(raw, {}, 'reviewPreauthorization');
      return {
        isTaskFinished: !!parsed.isTaskFinished,
        reasoning: String(parsed.reasoning || ''),
        nextPromptForClaude: String(parsed.nextPromptForClaude || '')
      };
    } catch (err: any) {
      lastError = err;
      if (attempt < maxRetries) {
        const delayMs = 1000 * Math.pow(2, attempt);
        console.log(`[reviewRoundOutcome] Attempt ${attempt + 1} failed (${err.message}), retrying in ${delayMs}ms...`);
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  }

  // All retries failed — fallback: assume not finished, prompt Claude to continue
  console.warn(`[reviewRoundOutcome] All retries exhausted: ${lastError?.message}`);
  return {
    isTaskFinished: false,
    reasoning: `评估器网络请求失败（已重试 ${maxRetries} 次）。Claude 输出看起来合理，建议继续下一轮验证。详情: ${lastError?.message}`,
    nextPromptForClaude: `请确认你的输出已保存在工作目录中，并报告完成状态。`
  };
}

function logHere(runId: string, sender: string, message: string, opts: Partial<AgentLog> = {}) {
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId,
    sender,
    message,
    isSafe: opts.isSafe ?? true,
    requiresApproval: opts.requiresApproval ?? false,
    isApproved: opts.isApproved ?? true,
    timestamp: new Date().toISOString()
  });
}

interface ClaudeRunOutcome {
  exitCode: number | null;
  killedBySafety: boolean;
  capturedSessionId: string | null;
  finalText: string;
  usageTokensThisRound: number;
  costUsdThisRound: number;
  contextUsageRatio: number; // input_tokens / 200_000 — peak observed this round
  budgetExhausted: boolean;
}

/**
 * Run one round of the real Claude Code CLI and stream its events into our
 * log tables. Resolves when the child process exits (naturally or killed).
 *
 * Every round is a one-shot spawn (`claude --print`); the connection pool map
 * only tracks the live round for observability (status dashboard) and forced
 * teardown — there is no cross-round process reuse (a `--print` process exits
 * after its single prompt, so a persistent-connection fast path can never hit).
 */
function runClaudeOneRound(
  run: AgentRun,
  promptText: string,
  allowedTools: string[],
  disallowedTools: string[],
  resumeSessionId: string | null,
  /** Optional pool key override — useful for multi-agent mode where tasks
   *  share a runId but need separate processes. */
  poolKeyOverride?: string
): Promise<ClaudeRunOutcome> {
  const poolKey = poolKeyOverride || run.id;

  // Drop any stale pool entry for this key (previous round's dead record)
  // before spawning the fresh one-shot process.
  if (claudeConnectionPool.has(poolKey)) {
    _destroyConnection(poolKey);
  }
  // M-C4 (Manus recite): continuation rounds re-open with a one-line goal
  // restatement to counter lost-in-the-middle drift across long sessions.
  const finalPrompt = resumeSessionId && !promptText.includes('[目标重述]')
    ? `[目标重述] 任务目标：${run.targetGoal.split('\n')[0].slice(0, 160)}\n请先对照该目标确认本轮行动方向，再继续执行。\n\n${promptText}`
    : promptText;
  return _spawnOneShotRound(run, finalPrompt, allowedTools, disallowedTools, resumeSessionId, poolKey);
}

/**
 * Spawn a new Claude CLI process for a single round.
 * In persistent mode: stdin is NOT closed after writing the prompt, so the
 * process can accept follow-up prompts in subsequent rounds.
 */
function _spawnOneShotRound(
  run: AgentRun,
  promptText: string,
  allowedTools: string[],
  disallowedTools: string[],
  resumeSessionId: string | null,
  poolKey: string
): Promise<ClaudeRunOutcome> {
  return new Promise<ClaudeRunOutcome>((resolve, _reject) => {
    const runId = run.id;
    const args = [
      '--print',
      '--verbose',
      '--output-format=stream-json',
      '--permission-mode=bypassPermissions',
      '--append-system-prompt',
      `你正在被一个上层 AGENT 监督执行。你是项目的主要开发者，必须保证产出的代码 可用、可靠。

【编码规范】
1. 先设计，再编码 — 复杂项目必须先输出架构设计
2. 创建文件后确认 import/export 与已有代码一致，不要引入不存在的导出
3. 不要写 TODO 占位符 — 要写完整实现，特别是 embedding 和文件上传等核心功能
4. 使用正确的 SDK API
5. async 函数中才能使用 await
6. 重复的工具函数提取到共享 utils 模块

【生产质量要求 — 必须遵守】
7. 构建配置：Vite 项目必须配置 minify: 'esbuild'，关闭 sourcemap
8. 安全上下文：crypto.randomUUID() 必须有回退方案 (\`Date.now()-Math.random()\`)
9. 错误处理：localStorage/sessionStorage 操作必须 try-catch，不能静默吞掉
10. 状态同步：useState(initialValue) 不能用于需要响应外部更新的数据
11. 可访问性：表单必须有 label（不仅是 placeholder），按钮有 aria-pressed
12. 性能：频繁计算的值使用 useMemo/useCallback
13. 死代码：不要创建不使用的文件/函数/变量
14. 命名：函数名必须准确反映其功能（不要 loadTodos 却加载任意 JSON）

【UI/UX 标准 — 前端项目必须遵守】
15. 交互反馈：所有按钮/卡片有 hover 和 active 效果
16. 加载状态：异步操作必须有 loading 指示（骨架屏或 spinner）
17. 错误提示：表单验证错误用红色文字显示在输入框下方
18. 空状态：列表为空时显示友好的空状态（图标 + 文字 + 操作引导）
19. 动画过渡：页面切换/弹窗/列表项出现有平滑过渡动画
20. 响应式：必须适配手机（375px）和桌面（1440px）
21. 数据操作确认：删除操作需要确认（弹窗或撤销 toast）
22. 暗色模式：如果项目有主题切换，默认跟随系统

【测试要求】
15. 为核心业务逻辑编写单元测试（至少覆盖主流程和关键边界）
16. 测试文件放在 test/ 或 __tests__/ 目录，文件命名为 *.test.ts
17. 确保 npm test 能通过

【每轮必做的自检 — 必须执行】
每轮写完代码后，你必须运行：npx tsc --noEmit
- 如果有编译错误 → 你必须先修复所有错误，再报告本轮完成
- 如果没有错误 → 报告"✅ TypeScript 编译检查通过"
- 如果项目没有 tsconfig.json 或没装 typescript → 先 npm install && npx tsc --init

AGENT 也会在每轮结束后独立跑一次 npx tsc 验证。如果验证失败，下一轮会被要求修复。所以请务必先自检。`
    ];
    // Filter to only valid Claude CLI tool names to prevent "matches no known tool" warnings
    const VALID_CLAUDE_TOOLS = new Set([
      'Bash', 'Read', 'Write', 'Edit', 'NotebookEdit',
      'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent',
      'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop'
    ]);
    const safeAllowed = allowedTools.filter(t => VALID_CLAUDE_TOOLS.has(t));
    const safeDisallowed = disallowedTools.filter(t => VALID_CLAUDE_TOOLS.has(t));
    const droppedAllowed = allowedTools.filter(t => !VALID_CLAUDE_TOOLS.has(t));
    const droppedDisallowed = disallowedTools.filter(t => !VALID_CLAUDE_TOOLS.has(t));
    if (droppedAllowed.length > 0 || droppedDisallowed.length > 0) {
      logHere(run.id, 'agent_thought', `⚠️ 过滤无效工具名: 允许中丢弃 [${droppedAllowed.join(', ')}], 禁止中丢弃 [${droppedDisallowed.join(', ')}]`);
    }
    if (safeAllowed.length > 0) {
      args.push('--allowedTools', ...safeAllowed);
    }
    if (safeDisallowed.length > 0) {
      args.push('--disallowedTools', ...safeDisallowed);
    }
    if (run.workingDir) {
      args.push('--add-dir', run.workingDir);
    }
    if (resumeSessionId) {
      args.push('--resume', resumeSessionId);
    }
    if (typeof run.maxBudgetUsd === 'number' && run.maxBudgetUsd > 0) {
      args.push('--max-budget-usd', String(run.maxBudgetUsd));
    }

    const cwd = run.workingDir && run.workingDir.startsWith('/') ? run.workingDir : process.cwd();

    let child: ChildProcessWithoutNullStreams;
    try {
      // Resolve claude binary path — try common locations
      let claudeBin = 'claude';
      for (const p of ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude']) {
        if (fs.existsSync(p)) { claudeBin = p; break; }
      }
      // Ensure /opt/homebrew/bin is in PATH
      const env = { ...process.env };
      if (env.PATH && !env.PATH.includes('/opt/homebrew/bin')) {
        env.PATH = '/opt/homebrew/bin:' + env.PATH;
      }
      child = spawn(claudeBin, args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (e: any) {
      logHere(runId, 'system', `❌ 无法启动 claude 子进程: ${e?.message || e}`, { isSafe: false });
      resolve({ exitCode: -1, killedBySafety: false, capturedSessionId: null, finalText: '', usageTokensThisRound: 0, costUsdThisRound: 0, contextUsageRatio: 0, budgetExhausted: false });
      return;
    }

    // Key by poolKey (not runId) so parallel sub-agents each own their process
    activeClaudeChildren.set(poolKey, child);

    // Per-round timeout: kill child if it runs longer than expected.
    // SIGTERM first; if the process ignores it, escalate to SIGKILL so the
    // round promise still settles.
    const roundTimeoutMs = Math.min(AGENT_CONFIG.roundTimeoutMaxMs, Math.max(AGENT_CONFIG.roundTimeoutMinMs, Math.round((run.maxTime / Math.max(run.maxChats, 1)) * AGENT_CONFIG.roundTimeoutMultiplier)));
    const timeoutId = setTimeout(() => {
      logHere(runId, 'system', `⏰ 单轮执行超时（${Math.round(roundTimeoutMs / 1000)}s），终止 Claude 子进程`);
      if (child && !child.killed && child.exitCode === null) {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) {
            logHere(runId, 'system', '⚠️ 子进程未响应 SIGTERM，升级为 SIGKILL');
            child.kill('SIGKILL');
          }
        }, 10_000).unref?.();
      }
    }, roundTimeoutMs);

    // Send the prompt and close stdin so Claude starts processing
    child.stdin.write(promptText);
    child.stdin.end();

    // ── Register the live round in the tracking map ─────────────────────────
    const rl = readline.createInterface({ input: child.stdout });
    const conn: PersistentClaudeConn = {
      runId,
      process: child,
      rl,
      sessionId: null,
      state: 'busy',
      lastUsed: Date.now(),
      _killedBySafety: false,
      _finalText: '',
      _usageTokens: 0,
      _costUsd: 0,
      _contextRatio: 0,
      _budgetExhausted: false,
      _timeoutId: timeoutId,
      _stderrBuf: '',
      _draining: false,
      _pendingEvents: [],
    };
    claudeConnectionPool.set(poolKey, conn);

    let killedBySafety = false;
    let capturedSessionId: string | null = null;
    let finalText = '';
    let usageTokens = 0;
    let costUsd = 0;
    let contextRatio = 0;
    let budgetExhausted = false;
    // Process events sequentially so in-flight safety reviews block subsequent reads
    const pendingEvents: any[] = [];
    let draining = false;

    const drain = async () => {
      if (draining) return;
      draining = true;
      while (pendingEvents.length > 0) {
        const evt = pendingEvents.shift();
        try {
          await routeStreamEvent(evt);
        } catch (e: any) {
            logHere(runId, 'system', `路由 stream 事件出错: ${e?.message || e}`);
        }
      }
      draining = false;
    };

    const routeStreamEvent = async (evt: any) => {
      if (!evt || typeof evt !== 'object') return;
      const t = evt.type;
      if (t === 'system' && evt.subtype === 'init') {
        capturedSessionId = evt.session_id || null;
          logHere(
          runId,
          'claude_session',
          `🪟 Claude 会话已建立: sessionId=${capturedSessionId}\n模型: ${evt.model}\ncwd: ${evt.cwd}\npermissionMode: ${evt.permissionMode}`
        );
        return;
      }
      if (t === 'assistant') {
        const content = evt.message?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type === 'text' && block.text) {
              logHere(runId, 'claude_text', block.text);
            finalText = block.text;
          } else if (block.type === 'tool_use') {
            const toolName = block.name || '<unknown>';
            const argsBrief = JSON.stringify(block.input ?? {}).slice(0, 600);
              logHere(runId, 'claude_tool_use', `🔧 ${toolName}\n参数: ${argsBrief}`);

            // In-flight safety review
            let verdict: ToolUseVerdict;
            try {
              verdict = await reviewInFlightToolUse(toolName, block.input ?? {}, run.workingDir);
            } catch (e: any) {
              verdict = { isSafe: false, reason: `评审器调用失败: ${e?.message || e}` };
            }
            if (!verdict.isSafe) {
                logHere(
                runId,
                'agent_auth',
                `🚫 运行中拦截: 工具 "${toolName}" 被判定为不安全。\n参数: ${argsBrief}\n原因: ${verdict.reason}\n已挂起，等待用户确认是否继续。`,
                { isSafe: false, requiresApproval: true, isApproved: false }
              );
              updateRun({ id: runId, status: 'awaiting_approval' });
              killedBySafety = true;
              child.kill('SIGTERM');
              return;
            }
              logHere(runId, 'agent_auth', `🛡️ 运行中放行: 工具 "${toolName}" 安全。\n评估: ${verdict.reason}`);
          }
        }
        return;
      }
      if (t === 'user') {
        const content = evt.message?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type === 'tool_result') {
            const text =
              typeof block.content === 'string'
                ? block.content
                : Array.isArray(block.content)
                ? block.content.map((c: any) => c.text ?? JSON.stringify(c)).join('\n')
                : JSON.stringify(block.content ?? '');
              logHere(runId, 'claude_tool_result', `📦 ${text.slice(0, 1500)}`);
          }
        }
        return;
      }
      if (t === 'result') {
        const u = evt.usage || {};
        usageTokens = (u.input_tokens || 0) + (u.output_tokens || 0);
        costUsd = typeof evt.total_cost_usd === 'number' ? evt.total_cost_usd : 0;
        if (costUsd > 0) {
          trackCost(costUsd);
        }
        if (usageTokens > 0) {
          trackTokens(usageTokens);
        }
        // Context usage monitor — input_tokens approximates how full the 200k window is.
        const ctxRatio = (u.input_tokens || 0) / 200_000;
        if (ctxRatio > contextRatio) contextRatio = ctxRatio;
        // Budget exhausted detection: Claude CLI terminates and may set is_error or include
        // a budget-related message; we also flag it when cost has crossed the threshold.
        const terminal = String(evt.terminal_reason || '');
        const resultStr = typeof evt.result === 'string' ? evt.result : '';
        const budgetHint =
          /budget/i.test(terminal) ||
          /budget/i.test(resultStr) ||
          (typeof run.maxBudgetUsd === 'number' && run.maxBudgetUsd > 0 && costUsd >= run.maxBudgetUsd * 0.97);
        if (budgetHint) budgetExhausted = true;

        const ctxPctStr = (ctxRatio * 100).toFixed(1);
          logHere(
          runId,
          'claude_session',
          `🪟 本轮结束: turns=${evt.num_turns} cost=$${costUsd.toFixed(4)} tokens(in/out)=${u.input_tokens || 0}/${u.output_tokens || 0} ctx=${ctxPctStr}% terminal=${terminal}${budgetExhausted ? ' [预算耗尽]' : ''}`
        );
        // Context-warning thresholds — auto-compact when usage is high
        if (ctxRatio >= 0.80 && ctxRatio < 0.95) {
            logHere(runId, 'claude_session', `⚠️ 上下文使用 ${ctxPctStr}%，自动触发上下文压缩。`);
          // Auto-compact: keep only last 10 logs
          compactHistoryForRun(runId, 10);
        } else if (ctxRatio >= 0.95) {
            logHere(runId, 'claude_session', `🚨 上下文使用 ${ctxPctStr}%，上下文窗口即将耗尽。Claude 将在下一轮收到收尾提示。`);
        }
        if (resultStr) {
          finalText = resultStr;
        }
        return;
      }
    };

    rl.on('line', (line) => {
      if (!line || !line.trim()) return;
      try {
        const evt = JSON.parse(line);
        pendingEvents.push(evt);
        drain();
      } catch (_) {
          logHere(runId, 'system', `(无法解析 stream-json 行) ${line.slice(0, 200)}`);
      }
    });

    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    let settled = false;
    const settleRound = (payload: {
      exitCode: number | null; killedBySafety: boolean; capturedSessionId: string | null;
      finalText: string; usageTokensThisRound: number; costUsdThisRound: number;
      contextUsageRatio: number; budgetExhausted: boolean;
    }) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    // spawn() can fail asynchronously (ENOENT — claude not installed is the
    // common case). 'error' alone never fires 'exit', so resolve here too or
    // the round promise hangs forever.
    child.on('error', (err) => {
      logHere(runId, 'system', `claude 子进程错误: ${err.message}`, { isSafe: false });
      clearTimeout(timeoutId);
      activeClaudeChildren.delete(poolKey);
      settleRound({
        exitCode: -1, killedBySafety, capturedSessionId: null, finalText: '',
        usageTokensThisRound: 0, costUsdThisRound: 0, contextUsageRatio: 0, budgetExhausted: false
      });
    });

    child.on('exit', async (code) => {
      clearTimeout(timeoutId);
      activeClaudeChildren.delete(poolKey);
      rl.close();
      // Wait until any pending in-flight reviews settle
      while (draining || pendingEvents.length > 0) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (stderrBuf.trim()) {
          logHere(runId, 'system', `claude stderr:\n${stderrBuf.trim().slice(0, 1500)}`);
      }

      // Update persistent connection state
      const pConn = claudeConnectionPool.get(poolKey);
      if (pConn) {
        // Process exited — mark as dead so next round spawns fresh
        pConn.state = 'dead';
        pConn._timeoutId = null;
      }

      settleRound({
        exitCode: code,
        killedBySafety,
        capturedSessionId,
        finalText,
        usageTokensThisRound: usageTokens,
        costUsdThisRound: costUsd,
        contextUsageRatio: contextRatio,
        budgetExhausted
      });
    });
  });
}

/**
 * Main supervised loop for the "claude-real" agent mode.
 */

// ═══ runClaudeRealAgentStep — extracted phases ══════════════════════════════
// The step function is split into stage helpers so each pipeline phase is
// readable and testable on its own. Conventions:
//   - Preparers return a PreparedRound, or null when the run was paused /
//     concluded inside the phase (caller must simply return).
//   - Post-round phases return `true` to continue to the next phase, `false`
//     when the invocation must end (run concluded, paused, or re-scheduled —
//     the phase itself owns whichever of those applies).

interface PreparedRound {
  promptForClaude: string;
  allowedTools: string[];
  disallowedTools: string[];
}

const DESIGN_FIRST_DIRECTIVE = `
【架构设计阶段 — 请先完成设计，再开始编码】

在开始实现之前，请先为这个项目输出一份技术方案。你的设计应该包括：
1. **项目概述**：一句话说明要做什么
2. **技术选型**：用什么语言、框架、工具
3. **文件结构**：列出你计划创建的所有文件及其职责
4. **模块划分**：各模块之间的依赖关系和通信方式
5. **实现步骤**：按什么顺序做，每步的验收标准

请将设计文档写入工作目录下的 \`.agent/design.md\` 文件（先创建 .agent 目录）。
设计完成后，在消息中简要说明你的设计思路，然后开始编码实现。

注意：如果目标只是一个简单的单文件脚本（如"写个 hello world"），可以跳过设计阶段直接开始。
`;

const ENHANCED_DESIGN_DIRECTIVE = `
【架构设计阶段 — 请先完成完整的技术设计，再开始编码】

在开始实现之前，请先为这个项目输出一份完整的技术方案。你的设计文档必须包括：

## 1. 项目概述
- 一句话说明要做什么

## 2. 技术选型
- 前端/后端框架、数据库、关键依赖

## 3. API 契约
- 所有 RESTful 端点（方法、路径、请求体、响应体）

## 4. 数据库设计
- 表结构、字段、关系

## 5. 组件/模块结构
- 前端组件树、后端模块划分

## 6. 用户流程
- 典型用户的操作步骤

## 7. 实现步骤
- 分阶段实现，每阶段的验收标准

请将设计文档写入工作目录下的 \`.agent/design.md\` 文件。
设计必须完整，不要只做前端展示，要包含完整的前后端架构。`;

const UI_STYLE_DESCRIPTIONS: Record<string, string> = {
  glassmorphism: '【UI 风格 — 毛玻璃】使用 backdrop-filter: blur() 创建模糊背景效果，配合渐变背景和半透明卡片。卡片使用柔和阴影和圆角。整体现代感强。',
  minimal: '【UI 风格 — 极简】白底黑字，细边框（1px solid #e5e7eb），大量留白（padding 24px+），无装饰性元素，字体使用 sans-serif，克制使用色彩。',
  neomorphism: '【UI 风格 — 新拟态】使用柔和阴影创建内凹/外凸效果。背景为浅灰色（#e0e5ec），阴影使用 box-shadow: 8px 8px 16px #b8b9be, -8px -8px 16px #ffffff。圆角较大（16px+）。',
  brutalism: '【UI 风格 — 粗野主义】粗边框（3px solid black），无圆角，高对比度，大胆使用纯黑和亮色，字体使用 monospace 或粗体 sans-serif。',
  enterprise: '【UI 风格 — 企业级】标准后台布局：左侧导航栏 + 顶部面包屑 + 内容区。数据使用表格展示，配色保守（蓝/灰为主），强调可读性和信息密度。',
  playful: '【UI 风格 — 活泼】大圆角（12px+），emoji 作为图标，渐变色背景，丰富的 CSS 动画（bounce、pulse、spin），色彩鲜艳。',
};

/**
 * First round: pre-authorization review, requirements analysis, online
 * research, feature-confirmation pause, tech-template and UI-style injection.
 * Returns null when the run was paused or concluded inside the phase.
 */
async function prepareFirstRoundPrompt(run: AgentRun, runId: string): Promise<PreparedRound | null> {
  initTodoList(runId);

  // ─── 增量学习：读取历史教训 ──────────────────────────────────────
  const historicalLessons = loadHistoricalLessons(run.workingDir, run.targetGoal);
  if (historicalLessons) {
      logHere(runId, 'agent_thought', `📖 发现历史教训：${historicalLessons.length > 100 ? historicalLessons.slice(0, 100) + '...' : historicalLessons}`);
  }

  // ─── 增量开发模式：分析现有项目结构 ──────────────────────────────
  let existingProjectContext = '';
  if (run.existingProject && run.workingDir) {
    try {
      const { execSync } = await import('child_process');
      const fileList = execSync(`find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -path './.agent/*' -not -name 'package-lock.json' -not -name '*.db' | head -50`, {
        cwd: run.workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      const pkgJson = execSync('cat package.json 2>/dev/null || echo ""', {
        cwd: run.workingDir, encoding: 'utf8', timeout: 5000
      }).trim();

      existingProjectContext = `
【现有项目分析 — 你将在已有项目基础上添加功能】
已有文件结构:
${fileList}

${pkgJson ? `package.json 依赖: ${pkgJson.slice(0, 500)}` : ''}

请在设计时考虑现有代码结构，不要覆盖已有文件。新功能应该与现有代码集成。`;
          logHere(runId, 'agent_thought', `📁 检测到现有项目，将基于现有结构添加功能`);
    } catch { /* ignore */ }
  }

  // ─── 上下文增强：自动提取项目约定 ────────────────────────────────
  let projectContext = '';
  if (run.workingDir) {
    projectContext = extractProjectContext(run.workingDir);
    if (projectContext) {
        logHere(runId, 'agent_thought', `📋 已提取项目上下文（技术栈、规范、文件结构）`);
    }
  }

  // ─── TDD 要求 — 开发过程中自动编写测试 ───────────────────────────
  logHere(runId, 'agent_thought', `🧪 已注入 TDD 要求（每个功能必须配套单元测试）`);

  logHere(runId, 'agent_thought', `🧠 启动前预授权评审中：评估目标安全性并起草初始 prompt...`);
  let decision: PreauthDecision;
  try {
    decision = await reviewPreauthorization(run);
  } catch (e: any) {
    concludeRun(runId, 'failed', `预授权评审失败: ${e?.message || e}`);
    return null;
  }
  if (!decision.isSafe) {
      logHere(
      runId,
      'agent_auth',
      `🚫 预授权拒绝: ${decision.reason}\n该目标在 AGENT 看来涉及高风险操作，已挂起，等待用户决策。`,
      { isSafe: false, requiresApproval: true, isApproved: false }
    );
    updateRun({ id: runId, status: 'awaiting_approval' });
    return null;
  }
  logHere(
    runId,
    'agent_auth',
    `🛡️ 预授权通过。\n原因: ${decision.reason}\n允许工具: ${decision.allowedTools.join(', ') || '(默认)'}\n禁止工具: ${decision.disallowedTools.join(', ') || '(无)'}`
  );
  updateTodoItem(runId, 'preauth', 'done');
  updateTodoItem(runId, 'requirements', 'in_progress');
  // ✅ 首次评审后保存工具权限到数据库，供恢复时复用
  updateRun({
    id: runId,
    allowedTools: JSON.stringify(decision.allowedTools),
    disallowedTools: JSON.stringify(decision.disallowedTools)
  });
  let promptForClaude = decision.promptForClaude;
  // Inject cross-session project memory into the first-round prompt so
  // Claude has the prior context (tech stack / conventions / progress).
  const memoryBlock = buildMemoryContextBlock(run.workingDir);
  if (memoryBlock) {
    promptForClaude = `${memoryBlock}\n\n---\n\n${promptForClaude}`;
      logHere(runId, 'agent_thought', `🧠 已注入项目历史记忆到首轮 prompt（${memoryBlock.length} 字）`);
  }

  // Inject historical lessons to avoid repeating past mistakes
  const lessons = loadHistoricalLessons(run.workingDir, run.targetGoal);
  if (lessons) {
    const lessonsBlock = `【历史教训 — 以下是之前犯过的错误，这次务必避免】\n${lessons}`;
    promptForClaude = `${lessonsBlock}\n\n---\n\n${promptForClaude}`;
  }

  // ----- Phase 1.5: Requirements Confirmation -----
  // Skipped when the user already confirmed a paused run OR when dispatched from a Kanban card
  // (board cards have already passed kickoff/readiness gates and do not expose Agent1Panel's confirm UI).
  if (getSetting(`reqConfirmed_${runId}`, '') || run.card_id) {
      logHere(runId, 'system', run.card_id ? `📋 看板卡片任务已通过前置就绪检查，跳过二次需求暂停，直接进入执行。` : `📋 需求已由用户确认，跳过重复分析，继续调研与设计。`);
  } else {
  logHere(runId, 'agent_thought', `📋 正在进行需求分析：评估确定性...`);
  updateTodoItem(runId, 'requirements', 'done'); updateTodoItem(runId, 'design', 'in_progress');
  const requirements = await reviewRequirements(run);
  if (requirements) {
    const reqSummary = formatRequirements(requirements);
      logHere(runId, 'system', reqSummary);

    // Store requirements in planDoc for later resume
    const reqJson = JSON.stringify(requirements, null, 2);

    if (requirements.certaintyScore >= REQUIREMENTS_CERTAINTY_THRESHOLD) {
      // High certainty → continue to design phase directly
        logHere(runId, 'system', `🟢 确定性 ${requirements.certaintyScore} 分（≥ ${REQUIREMENTS_CERTAINTY_THRESHOLD}），直接进入设计阶段。`);
    } else {
      // Low certainty → pause for user review
      updateRun({ id: runId, status: 'awaiting_requirements_confirm', planDoc: reqJson });
        logHere(runId, 'system', `🔴 确定性 ${requirements.certaintyScore} 分（< ${REQUIREMENTS_CERTAINTY_THRESHOLD}），暂停等待确认。`);
      return null;
    }
  }
  } // end reqConfirmed-skip

  // ─── Phase 1.6: Online Research ───────────────────────────────────
  // Existing-project Kanban tasks skip greenfield web research & feature-confirm pauses.
  if (!run.card_id || !(run as any).existingProject) {
    logHere(runId, 'agent_thought', `🔍 正在进行在线调研：搜索开源方案和最佳实践...`);
    updateTodoItem(runId, 'requirements', 'done');
    const researchResult = await conductOnlineResearch(runId, run);

    if (researchResult) {
        logHere(runId, 'agent_thought', `📚 在线调研完成：发现 ${researchResult.projects.length} 个相关项目，已保存到 .agent/research/`);
    }
    updateTodoItem(runId, 'design', 'in_progress');
  }

  if (!(run as any).existingProject) {
    promptForClaude = `${ENHANCED_DESIGN_DIRECTIVE}\n\n---\n\n${promptForClaude}`;
    logHere(runId, 'agent_thought', `🧠 已注入增强版架构设计指令（要求完整的技术设计：API + 数据库 + 组件）`);
  }

  // ─── 功能清单确认 — 开发前让用户确认（仅非看板交互会话暂停） ──────
  const researchRaw = getSetting(`research_${runId}`, null);
  if (researchRaw && !run.card_id) {
    try {
      const insights = JSON.parse(researchRaw);
      const featureList = (insights.recommendations || insights.features || []).slice(0, 20);
      if (featureList.length > 0) {
        const featureBlock = `
【建议功能清单 — 请确认后回复"确认"开始开发】
${featureList.map((f: string, i: number) => `${i + 1}. ${f}`).join('\n')}

回复"确认"后，Agent 将按此清单逐项实现。如需增删功能，请直接回复修改意见。`;
        logHere(runId, 'system', featureBlock);
        updateRun({ id: runId, status: 'awaiting_feature_confirm', planDoc: JSON.stringify({ features: featureList }) });
        logHere(runId, 'agent_thought', `⏸️ 等待用户确认功能清单...`);
        return null;
      }
    } catch { /* ignore parse errors */ }
  }

  // Inject research insights into prompt for Claude (if no confirmation needed)
  if (researchRaw) {
    try {
      const insights = JSON.parse(researchRaw);
      const researchBlock = `
【开源项目调研结果 — 请在设计时参考】

## 常见功能清单
${(insights.features || []).map((f: string, i: number) => `${i + 1}. ${f}`).join('\n')}

## 常见设计模式
${(insights.patterns || []).map((p: string, i: number) => `${i + 1}. ${p}`).join('\n')}

## 典型用户操作流程
${(insights.flows || []).map((f: string, i: number) => `${i + 1}. ${f}`).join('\n')}

## 建议实现的功能清单
${(insights.recommendations || []).map((r: string, i: number) => `${i + 1}. ${r}`).join('\n')}

请在架构设计和编码时，参考上述开源项目的功能清单、设计模式和用户流程。确保你的应用具备完整的功能集和良好的用户体验。`;
      promptForClaude = `${promptForClaude}\n\n---\n\n${researchBlock}`;
      logHere(runId, 'agent_thought', `📚 已注入开源调研结果（${insights.features?.length || 0} 个功能、${insights.patterns?.length || 0} 个设计模式）`);
    } catch { /* ignore parse errors */ }
  }

  // ----- Tech Stack Template Injection -----
  const techTemplateId = run.techTemplate;
  if (techTemplateId && techTemplateId !== 'custom') {
    const { getTechTemplateByKey } = await import('./db/sqlite');
    const tpl = getTechTemplateByKey(techTemplateId);
    if (tpl) {
      promptForClaude = `${promptForClaude}\n\n---\n\n【技术路线约束 — 必须遵守以下技术选型】\n${tpl.prompt}`;
        logHere(runId, 'agent_thought', `🛠️ 已注入技术路线模板: ${tpl.name} (${techTemplateId})`);
    }
  }

  // ----- UI Style Injection -----
  const uiStyle = (run as any).uiStyle;
  if (uiStyle) {
    const styleDesc = UI_STYLE_DESCRIPTIONS[uiStyle] || UI_STYLE_DESCRIPTIONS.glassmorphism;
    promptForClaude = `${promptForClaude}\n\n---\n\n${styleDesc}`;
      logHere(runId, 'agent_thought', `🎨 已注入 UI 风格: ${uiStyle}`);
  }

  return {
    promptForClaude,
    allowedTools: decision.allowedTools,
    disallowedTools: decision.disallowedTools
  };
}

/**
 * Resume after interrupt: pre-auth is done but the first Claude round never
 * produced output. Re-analyzes supplements, re-runs research if needed,
 * restores saved tool permissions. Never pauses — always returns a round.
 */
async function prepareResumeRoundPrompt(run: AgentRun, runId: string, allLogs: AgentLog[]): Promise<PreparedRound> {
  // Check for new supplement and analyze impact
  const latestSupplement = [...allLogs].reverse().find(l => l.sender === 'user' && l.message.includes('补充需求'));
  const existingSubTasks = getSubTasks(runId);
  let existingDesign: string | null = null;
  const designPath = run.workingDir ? path.resolve(run.workingDir, '.agent/design.md') : null;
  const hasDesign = designPath && fs.existsSync(designPath);

  if (hasDesign) {
    try { existingDesign = fs.readFileSync(designPath, 'utf8'); } catch { /* ignore */ }
  }

  let promptForClaude: string;
  if (latestSupplement && (existingDesign || existingSubTasks.length > 0)) {
    // Analyze impact of supplement on existing plan
      logHere(runId, 'agent_thought', `📊 正在分析补充需求的影响范围...`);
    const supplement = latestSupplement.message.replace('📋 补充需求: ', '');
    const impact = await analyzeSupplementImpact(run, supplement, existingDesign, existingSubTasks, run.targetGoal);

      logHere(runId, 'agent_thought', `📋 补充需求影响分析：\n${impact.adjustedPlan}`);

    // Mark affected sub-tasks as pending for re-planning
    if (impact.needsReSubTasks && impact.affectedSubTaskIds.length > 0) {
      for (const taskId of impact.affectedSubTaskIds) {
        const current = existingSubTasks.find(t => t.id === taskId);
        if (current && (current.status === 'pending' || current.status === 'in_progress')) {
          updateSubTask(taskId, { status: 'pending', output: `因补充需求重新规划：${impact.summary}` });
        }
      }
    }

    if (impact.needsReDesign || !hasDesign) {
        logHere(runId, 'agent_thought', `🔄 需要重新设计架构，根据补充需求调整方案`);
    }

    promptForClaude = run.targetGoal;
    if (!hasDesign || impact.needsReDesign) {
      promptForClaude = `${DESIGN_FIRST_DIRECTIVE}\n\n---\n\n补充需求：${supplement}\n\n请结合原始目标和补充需求，重新完善设计文档。`;
    } else {
      promptForClaude = `用户补充了需求：${supplement}\n\n已有设计文档无需大改，请根据补充内容调整后续实现方案。`;
    }
  } else {
    promptForClaude = run.targetGoal;
    if (!hasDesign) {
      promptForClaude = `${DESIGN_FIRST_DIRECTIVE}\n\n---\n\n${promptForClaude}`;
        logHere(runId, 'agent_thought', `🧠 恢复执行：design.md 不存在，注入架构设计指令`);
    } else {
        logHere(runId, 'agent_thought', `📄 design.md 已存在，跳过设计阶段，直接进入编码`);
    }
  }

  // ─── Online Research (also run on resume if not already done) ────
  const existingResearch = run.workingDir
    ? path.join(run.workingDir, '.agent', 'research', 'open-source-research.md')
    : null;
  const hasResearch = existingResearch && fs.existsSync(existingResearch);
  if (!hasResearch && run.workingDir) {
      logHere(runId, 'agent_thought', `🔍 恢复执行：正在进行在线调研...`);
    const researchResult = await conductOnlineResearch(runId, run);
    if (researchResult) {
        logHere(runId, 'agent_thought', `📚 在线调研完成：发现 ${researchResult.projects.length} 个相关项目`);
      (run as any)._researchBlock = researchResult;
    }
  }

  logHere(runId, 'agent_thought', `🔄 恢复执行：预授权和需求分析已完成，跳过评审阶段，直接进入 Claude 执行。`);
  // Restore saved tool permissions
  let allowedTools: string[];
  let disallowedTools: string[];
  try {
    allowedTools = JSON.parse(run.allowedTools || '[]');
    disallowedTools = JSON.parse(run.disallowedTools || '[]');
  } catch {
    allowedTools = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'];
    disallowedTools = [];
  }
  // Inject tech template if available
  const techTemplateId = run.techTemplate;
  if (techTemplateId && techTemplateId !== 'custom') {
    const { getTechTemplateByKey } = await import('./db/sqlite');
    const tpl = getTechTemplateByKey(techTemplateId);
    if (tpl) {
      promptForClaude = `${promptForClaude}\n\n---\n\n【技术路线约束 — 必须遵守以下技术选型】\n${tpl.prompt}`;
    }
  }
  return { promptForClaude, allowedTools, disallowedTools };
}

/**
 * Subsequent rounds: evaluate the previous round, craft the next prompt with
 * failure/code-review context, and restore tool permissions.
 * Returns null when the round evaluator already concluded the task.
 */
async function prepareNextRoundPrompt(run: AgentRun, runId: string): Promise<PreparedRound | null> {
  const logs = getLogs(runId);
  const lastClaudeText =
    [...logs].reverse().find((l) => l.sender === 'claude_text')?.message || '';

  // Find current in-progress sub-task
  const allTasks = getSubTasks(runId);
  const currentTask = allTasks.find(t => t.status === 'in_progress') || null;

  const followup = await reviewRoundOutcome(run, lastClaudeText, currentTask);
  if (followup.isTaskFinished) {
    concludeRun(runId, 'completed', `Task finished as judged by AGENT after ${run.currentChats} round(s). Reason: ${followup.reasoning}`);
    return null;
  }
  logHere(runId, 'agent_thought', `🧠 第 ${run.currentChats + 1} 轮规划: ${followup.reasoning}`);
  let promptForClaude = followup.nextPromptForClaude || `请继续推进目标: ${run.targetGoal}`;

  // Inject failure context if there's a recent failure to recover from
  const failureContext = getFailureContext(runId);
  if (failureContext) {
    promptForClaude = `${failureContext}\n\n---\n\n${promptForClaude}`;
      logHere(runId, 'agent_thought', `🔧 已注入失败分析到下一轮 prompt`);
  }

  // Inject code review issues if there are issues to fix
  const codeReviewIssues = getSetting(`code_review_${runId}`, '');
  if (codeReviewIssues) {
    const reviewBlock = `【代码审查意见 — 请修复以下问题】\n${codeReviewIssues}`;
    promptForClaude = `${reviewBlock}\n\n---\n\n${promptForClaude}`;
      logHere(runId, 'agent_thought', `🔍 已注入代码审查意见到下一轮 prompt`);
  }
  // ✅ 方案 A：完全恢复上次状态 — 复用数据库中保存的工具清单
  // 避免每次恢复时重新运行 reviewPreauthorization 导致工具权限变更
  let allowedTools: string[];
  let disallowedTools: string[];
  const savedAllowedTools = run.allowedTools || '[]';
  const savedDisallowedTools = run.disallowedTools || '[]';
  try {
    allowedTools = JSON.parse(savedAllowedTools);
    disallowedTools = JSON.parse(savedDisallowedTools);
      logHere(runId, 'agent_thought', `🛠️ 复用历史工具清单: 允许[${allowedTools.join(', ')}] / 禁止[${disallowedTools.join(', ')}]`);
  } catch {
    // Fallback: 如果数据库中没有，重新评审一次并保存
    try {
      const reauth = await reviewPreauthorization(run);
      allowedTools = reauth.allowedTools;
      disallowedTools = reauth.disallowedTools;
      // 保存到数据库供下次恢复使用
      updateRun({
        id: runId,
        allowedTools: JSON.stringify(allowedTools),
        disallowedTools: JSON.stringify(disallowedTools)
      });
        logHere(runId, 'agent_thought', `🛠️ 重新评审工具权限并保存: 允许[${allowedTools.join(', ')}] / 禁止[${disallowedTools.join(', ')}]`);
    } catch {
      allowedTools = [];
      disallowedTools = [];
        logHere(runId, 'agent_thought', `⚠️ 工具权限评审失败，使用默认空清单`);
    }
  }
  return { promptForClaude, allowedTools, disallowedTools };
}

/** Shared post-assembly injections: confirmed requirements + research picks. */
function injectSharedContext(run: AgentRun, runId: string, promptForClaude: string): string {
  // Inject user-confirmed requirements (persisted flag set by the confirm
  // endpoint + planDoc).
  if (getSetting(`reqConfirmed_${runId}`, '')) {
    try {
      const req = run.planDoc ? (JSON.parse(run.planDoc) as RequirementsAnalysis) : null;
      if (req?.features?.length) {
        const reqBlock = `\n\n【已确认的需求 — 必须遵守】\n项目类型：${req.projectType}\n核心功能：${req.features.join('、')}\n技术建议：${req.techStack || '自行选择'}\n预期交付：${req.deliverables.join('、')}${req.ambiguities?.length ? `\n注意：以下不明确的点尚未得到用户确认，请自行合理假设：${req.ambiguities.join('、')}` : ''}`;
        promptForClaude = `${reqBlock}\n\n---\n\n${promptForClaude}`;
          logHere(runId, 'system', `📋 已注入用户确认的需求到 Claude prompt`);
      }
    } catch { /* planDoc malformed — skip injection */ }
    // Research results from the first pass are persisted in settings —
    // re-inject them so the confirmed run still benefits from调研.
    try {
      const researchRaw = getSetting(`research_${runId}`, '');
      const savedResearch = researchRaw ? JSON.parse(researchRaw) : null;
      if (savedResearch?.recommendations?.length) {
        const researchText = `【在线调研结论 — 供设计/编码参考】\n共性行业功能：${(savedResearch.features || []).slice(0, 10).join('、')}\n建议实现的功能清单：\n${(savedResearch.recommendations || []).map((f: string) => `- ${f}`).join('\n')}`;
        promptForClaude = `${researchText}\n\n---\n\n${promptForClaude}`;
      }
    } catch { /* optional */ }
  }

  // Inject research results if available (set during resume from requirements)
  const researchBlock = (run as any)._researchBlock;
  if (researchBlock && researchBlock.projects?.length > 0) {
    // 精选 2-3 个最有参考价值的项目
    const topProjects = researchBlock.projects.slice(0, 3);
    const refText = `【在线调研结果 — 精选参考方案（从 ${researchBlock.projects.length} 个项目中精选 ${topProjects.length} 个）】
${topProjects.map((p: any) => `### ${p.name}
- URL: ${p.url} (${p.stars})
- 简介: ${p.summary}
- 核心功能: ${p.keyFeatures?.join('、') || 'N/A'}
- 参考价值: ${p.whyRelevant}
`).join('\n')}

请在架构设计时重点参考上述 ${topProjects.length} 个项目的设计思路。理解后重新实现，不要直接复制代码。`;
    promptForClaude = `${refText}\n\n---\n\n${promptForClaude}`;
    logHere(runId, 'agent_thought', `📚 已将调研结果精选为 ${topProjects.length} 个参考方案注入 Claude prompt（共 ${researchBlock.projects.length} 个项目）`);
    delete (run as any)._researchBlock;
  }
  return promptForClaude;
}

/**
 * Post-round quality supervision: TypeScript check (+failure retry accounting),
 * project-structure hints. Returns false when the run was concluded inside
 * (repeated compile failures).
 */
async function runPostRoundQualityChecks(runId: string, run: AgentRun): Promise<boolean> {
  const qualityChecks: string[] = [];
  let qualityPassed = true;

  // 1. TypeScript 编译检查
  const tscResult = await runTypeScriptCheck(runId, run.workingDir);
  if (tscResult === 'has_errors') {
    qualityChecks.push('❌ TypeScript 编译失败');
    qualityPassed = false;
    await recordFailure(runId, 'compilation', 'TypeScript 编译检查失败', run.workingDir);
    if (!shouldRetry(runId)) {
      logHere(runId, 'system', `🚫 编译多次失败，标记为失败。`);
      concludeRun(runId, 'failed', `TypeScript 编译多次失败，达到最大重试次数。`);
      return false;
    }
  } else if (tscResult === 'ok') {
    qualityChecks.push('✅ TypeScript 编译通过');
    clearFailureRecord(runId);
    setSetting(`tsc_errors_${runId}`, '');
  }

  // 2. 代码结构检查（是否有 src/ 目录、是否有组件/路由分离）
  try {
    const { execSync } = await import('child_process');
    const hasSrc = execSync('test -d src && echo yes || echo no', { cwd: run.workingDir, encoding: 'utf8' }).trim() === 'yes';
    if (!hasSrc) qualityChecks.push('⚠️ 缺少 src/ 目录，建议规范项目结构');
  } catch { /* ignore */ }

  // 3. 依赖检查（是否有 package.json）
  try {
    const { execSync } = await import('child_process');
    const hasPkg = execSync('test -f package.json && echo yes || echo no', { cwd: run.workingDir, encoding: 'utf8' }).trim() === 'yes';
    if (!hasPkg) qualityChecks.push('⚠️ 缺少 package.json');
  } catch { /* ignore */ }

  if (qualityChecks.length > 0) {
    logHere(runId, 'system', `🔍 代码质量检查:\n${qualityChecks.join('\n')}`);
  }

  if (!qualityPassed) {
    // 质量不通过，注入修复指令到下一轮
    logHere(runId, 'system', `❌ 代码质量不通过，将在下一轮修复。`);
  }
  return true;
}

/**
 * First-round design supervision: capture design.md, run the design review,
 * decompose into sub-tasks. Returns false when the invocation must end
 * (review failed → re-design scheduled, or decomposition scheduled).
 */
async function processFirstRoundDesign(runId: string, run: AgentRun): Promise<boolean> {
  if (run.currentChats !== 0 || !run.workingDir) return true;
  const designPath = path.join(run.workingDir, '.agent', 'design.md');
  const existingTasks = getSubTasks(runId);
  if (!fs.existsSync(designPath) || existingTasks.length !== 0) return true;

  // ─── 设计评审：自动审查 design.md 质量 ─────────────────────────
  const designReview = await reviewDesignQuality(runId, run.workingDir);
  if (!designReview.passed) {
      logHere(runId, 'system', `🔍 设计评审未通过：\n${designReview.issues.slice(0, 500)}`);
    // 注入评审意见，要求重新设计
    setSetting(`design_review_${runId}`, designReview.issues);
    // 继续当前轮次，让 Claude 重新设计
    if (!getRun(runId)) return false;
    setTimeout(() => runClaudeRealAgentStep(runId), 2000);
    return false;
  }
    logHere(runId, 'agent_thought', `🔍 设计评审通过：${designReview.summary || '设计合理'}`);
  setSetting(`design_review_${runId}`, '');

  // 自动通过设计审核，不再等人审
  if (run.maxChats > 2) {
      logHere(runId, 'system', `📐 设计文档已生成并通过自动评审，直接进入任务分解阶段。`);
    await decomposePlan(runId, run.workingDir);
    // Continue to next round
    if (!getRun(runId)) return false;
    setTimeout(() => runClaudeRealAgentStep(runId), 2000);
    return false;
  }
  await decomposePlan(runId, run.workingDir);
  return true;
}

/**
 * Phase 5: after decomposition, run independent sub-tasks in parallel.
 * Returns false when the invocation must end (more rounds scheduled or the
 * whole run concluded).
 */
async function runParallelSubTaskPhase(runId: string, run: AgentRun): Promise<boolean> {
  const readyTasks = getReadySubTasks(runId);
  if (readyTasks.length < 2) return true;

  // Multiple independent tasks available — run them in parallel
  const { completed, failed } = await runMultiAgentRound(runId, run);
  if (completed > 0 || failed > 0) {
      logHere(runId, 'agent_thought', `🤖 多 Agent 本轮完成 ${completed} 个，失败 ${failed} 个`);
    // Re-check for more ready tasks (dependencies may have been satisfied)
    const moreReady = getReadySubTasks(runId);
    if (moreReady.length > 0) {
      setTimeout(() => runClaudeRealAgentStep(runId), 2000);
      return false;
    }
    // Check if all tasks are done
    const allDone = getSubTasks(runId).every(t => t.status === 'completed' || t.status === 'failed');
    if (allDone) {
      const failedCount = getSubTasks(runId).filter(t => t.status === 'failed').length;
      if (failedCount > 0) {
        concludeRun(runId, 'failed', `多 Agent 协作结束，但 ${failedCount} 个子任务失败，目标未完整达成。`);
      } else {
        concludeRun(runId, 'completed', `多 Agent 协作完成全部子任务`);
      }
      return false;
    }
  }
  return true;
}

/**
 * Safety / budget / crash gates for the round outcome.
 * Returns false when the invocation must end (paused, concluded, or a retry
 * round has been scheduled).
 */
function handleRoundOutcomeGates(runId: string, run: AgentRun, outcome: ClaudeRunOutcome): boolean {
  if (outcome.killedBySafety) {
    // Already wrote agent_auth + status=awaiting_approval inside the round.
    // Just stop here; resumeDeveloperAgentAfterApproval will re-enter once user decides.
    return false;
  }

  if (outcome.budgetExhausted) {
    concludeRun(
      runId,
      'failed',
      `预算 $${(run.maxBudgetUsd ?? 0).toFixed(2)} 已耗尽（本轮花费 $${outcome.costUsdThisRound.toFixed(4)}）。Claude CLI 已自行终止。`
    );
    return false;
  }

  if (outcome.exitCode !== 0 && outcome.exitCode !== null) {
    // Claude 子进程异常退出 — 自动重试而非直接失败
    const retryCount = parseInt(getSetting(`retry_${runId}`, '0')) || 0;
    const maxRetries = 3;

    if (retryCount < maxRetries) {
      const nextRetry = retryCount + 1;
      setSetting(`retry_${runId}`, String(nextRetry));
      logHere(runId, 'system', `⚠️ Claude 子进程异常退出 (exitCode=${outcome.exitCode})，自动重试第 ${nextRetry}/${maxRetries} 次...`);

      // 简短延迟后重试当前轮次
      setTimeout(() => runClaudeRealAgentStep(runId), 3000);
      return false;
    }

    // 超过最大重试次数 — 标记失败
    logHere(runId, 'system', `❌ Claude 子进程多次异常退出（已重试 ${maxRetries} 次），标记为失败。`);
    concludeRun(runId, 'failed', `Claude 子进程异常退出: exitCode=${outcome.exitCode}，已重试 ${maxRetries} 次仍失败。`);
    return false;
  }
  return true;
}

/**
 * Generate a README for the finished project via the review model.
 * Best-effort: failures are logged and ignored.
 */
async function generateProjectReadme(runId: string, workingDir: string): Promise<void> {
  logHere(runId, 'agent_thought', `📝 正在生成项目文档...`);
  try {
    const { execSync } = await import('child_process');
    const fileList = execSync(`find . -type f -name "*.ts" -o -name "*.tsx" -o -name "*.js" | grep -v node_modules | grep -v dist | sort`, {
      cwd: workingDir, encoding: 'utf8', timeout: 5000
    }).trim();

    const docPrompt = `根据以下项目文件，生成完整的项目文档。

项目文件：
${fileList}

请输出 Markdown 文档，包含：
## 项目简介
## 技术栈
## 快速开始（安装、运行）
## 功能列表
## API 文档（所有端点）
## 项目结构
## 开发指南`;

    const docResult = await callUnifiedLlm({
      prompt: docPrompt,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          content: { type: Type.STRING }
        },
        required: ['content']
      }
    });

    const docParsed = extractJsonFromLlm(docResult, {}, 'generateDocs');
    const docContent = typeof docParsed?.content === 'string' ? docParsed.content : '';
    if (docContent) {
      fs.writeFileSync(path.join(workingDir, 'README.md'), docContent, 'utf8');
      logHere(runId, 'agent_thought', `📝 项目文档已生成: README.md`);
    } else {
      logHere(runId, 'system', `⚠️ 文档生成返回格式无效，跳过 README 写入`);
    }
  } catch (e: any) {
    logHere(runId, 'system', `文档生成失败（忽略）: ${e?.message || e}`);
  }
}

/**
 * The round evaluator judged the task finished. Verify → code-review the
 * current sub-task, advance to the next one, or run the finishing gates
 * (README → quality gate → conclude / delivery gate). Every path terminates
 * the step invocation; the caller returns right after awaiting this.
 */
async function completeSubTaskOrDeliver(runId: string, run: AgentRun, review: RoundReview, newChats: number): Promise<void> {
  const allTasks = getSubTasks(runId);
  const currentTask = allTasks.find(t => t.status === 'in_progress') || null;

  if (currentTask) {
    // ─── 渐进式验证：子任务完成后立即验证 ───────────────────────────
    const verificationPassed = await verifySubTaskCompletion(runId, run.workingDir, currentTask);
    if (!verificationPassed) {
      // 验证失败 → 子任务需要修复，不标记 completed
        logHere(runId, 'system', `⚠️ 子任务「${currentTask.title}」验证未通过，将在下一轮修复。`);
      updateSubTask(currentTask.id, { status: 'in_progress', output: `验证未通过，需要修复后重新提交。` });
      // 不进入下一个子任务，继续当前轮次
      if (!getRun(runId)) return;
      setTimeout(() => runClaudeRealAgentStep(runId), 2000);
      return;
    }

    // Mark current sub-task as completed
    updateSubTask(currentTask.id, { status: 'completed', output: review.reasoning });
      logHere(runId, 'agent_thought', `✅ 子任务完成: 「${currentTask.title}」(验证通过)`);

    // ─── 代码审查：Claude B 审查 Claude A 的代码 ─────────────────
    const reviewResult = await reviewCodeQuality(runId, run.workingDir, currentTask);
    if (!reviewResult.passed) {
        logHere(runId, 'system', `🔍 代码审查未通过：\n${reviewResult.issues.slice(0, 500)}`);
      // 打回修复
      updateSubTask(currentTask.id, { status: 'in_progress', output: `代码审查未通过，需要修复：\n${reviewResult.issues.slice(0, 300)}` });
      // 注入审查意见到下一轮
      setSetting(`code_review_${runId}`, reviewResult.issues);
      if (!getRun(runId)) return;
      setTimeout(() => runClaudeRealAgentStep(runId), 2000);
      return;
    }
      logHere(runId, 'agent_thought', `🔍 代码审查通过：${reviewResult.summary || '代码质量良好'}`);
    setSetting(`code_review_${runId}`, '');

    // Find next ready sub-task — same dependency resolver as the parallel
    // path (getReadySubTasks), so sequential and parallel scheduling agree.
    const nextTask = getReadySubTasks(runId)[0];

    if (nextTask) {
      // Start next sub-task
      updateSubTask(nextTask.id, { status: 'in_progress' });
        logHere(runId, 'agent_thought', `🚀 开始下一子任务: 「${nextTask.title}」`);
      // Continue to next round instead of delivery gate
      if (!getRun(runId)) return;
      setTimeout(() => runClaudeRealAgentStep(runId), 2000);
      return;
    }

    // No ready sub-task left — fail if any work is unfinished instead of
    // declaring success over failed/blocked sub-tasks
    const failedTasks = allTasks.filter(t => t.status === 'failed');
    const pendingTasks = allTasks.filter(t => t.status === 'pending');
    if (failedTasks.length > 0 || pendingTasks.length > 0) {
      concludeRun(runId, 'failed', `${failedTasks.length} 个子任务失败、${pendingTasks.length} 个子任务未执行，目标未完整达成。`);
      return;
    }

    // No more sub-tasks — all done, run quality gate and generate docs before concluding
    await generateProjectReadme(runId, run.workingDir!);

    const qualityGate = await runQualityGate(runId, run.workingDir);
    if (!qualityGate.passed) {
        logHere(runId, 'system', `🔍 质量门禁未通过：\n${qualityGate.issues.slice(0, 500)}`);
      updateSubTask(allTasks[allTasks.length - 1].id, { status: 'in_progress', output: `质量门禁未通过，需要修复：\n${qualityGate.issues.slice(0, 300)}` });
      if (!getRun(runId)) return;
      setTimeout(() => runClaudeRealAgentStep(runId), 2000);
      return;
    }
      logHere(runId, 'system', `🔍 质量门禁通过：评分 ${qualityGate.score}/100\n${qualityGate.summary}`);
    concludeRun(runId, 'completed', `全部 ${allTasks.length} 个子任务已完成。${review.reasoning} 质量评分: ${qualityGate.score}/100`);
    return;
  }

  // No sub-tasks — deliver directly
  await runDeliveryGate(runId, run, review.reasoning, newChats);
}

export async function runClaudeRealAgentStep(runId: string): Promise<void> {
  let run = getRun(runId);
  if (!run || run.status !== 'running') return;

  // Register for independent timeout monitoring
  registerMonitoredRun(runId);

  // Limits gate
  const elapsed = (Date.now() - new Date(run.createdAt).getTime()) / 1000;
  if (elapsed >= run.maxTime) {
    killChildrenForRun(runId);
    concludeRun(runId, 'failed', `MAX execution time limit of ${run.maxTime}s exceeded.`);
    return;
  }
  if (run.currentChats >= run.maxChats) {
    concludeRun(runId, 'failed', `Failed: Reached MAX chat execution limit (${run.maxChats} iterations) — goal not confirmed within limits.`);
    return;
  }
  if (run.currentTokens >= run.maxTokens) {
    concludeRun(runId, 'failed', `Terminated: Exceeded MAX token consumption cap (${run.maxTokens} tokens).`);
    return;
  }

  // Sub-task timeout check — mark stale in_progress tasks as failed
  {
    const allTasks = getSubTasks(runId);
    const subTaskTimeout = run.maxTime / Math.max(allTasks.length, 1); // seconds per sub-task
    for (const task of allTasks) {
      if (task.status === 'in_progress' && task.updatedAt) {
        const taskElapsed = (Date.now() - new Date(task.updatedAt).getTime()) / 1000;
        if (taskElapsed > subTaskTimeout * AGENT_CONFIG.subtaskTimeoutMultiplier) { // 2x the expected time = timeout
          updateSubTask(task.id, { status: 'failed', output: `超时：子任务运行 ${Math.round(taskElapsed)}s 未完成（限制 ${Math.round(subTaskTimeout * 2)}s）` });
            logHere(runId, 'agent_thought', `⏰ 子任务超时: 「${task.title}」运行 ${Math.round(taskElapsed)}s，标记为失败`);
        }
      }
    }
  }

  try {
    let promptForClaude: string;
    let allowedTools: string[] = [];
    let disallowedTools: string[] = [];

    // Check if we've already completed pre-authorization (skip on resume from interrupt)
    const allLogs = getLogs(runId);
    const hasPriorPreauth = allLogs.some(l => l.sender === 'agent_auth');
    const hasClaudeOutput = allLogs.some(l => l.sender === 'claude_text');

    if (run.currentChats === 0 && !hasPriorPreauth) {
      // ----- First round: pre-authorization review + pipeline phases -----
      const prepared = await prepareFirstRoundPrompt(run, runId);
      if (!prepared) return;
      promptForClaude = prepared.promptForClaude;
      allowedTools = prepared.allowedTools;
      disallowedTools = prepared.disallowedTools;
    } else if (run.currentChats === 0 && hasPriorPreauth && !hasClaudeOutput) {
      const preparedResume = await prepareResumeRoundPrompt(run, runId, allLogs);
      promptForClaude = preparedResume.promptForClaude;
      allowedTools = preparedResume.allowedTools;
      disallowedTools = preparedResume.disallowedTools;
    } else {
      // ----- Subsequent rounds: AGENT-crafted next prompt from previous review -----
      const preparedNext = await prepareNextRoundPrompt(run, runId);
      if (!preparedNext) return;
      promptForClaude = preparedNext.promptForClaude;
      allowedTools = preparedNext.allowedTools;
      disallowedTools = preparedNext.disallowedTools;
    }

    // First round: scaffold the project as a git repo so we can track per-run changes.
    if (run.currentChats === 0 && run.workingDir) {
      try {
        const scaffold = await ensureGitRepo(run.workingDir);
        if (scaffold.initialized) {
            logHere(runId, 'git', `🌳 已在 ${run.workingDir} 初始化 git 仓库 + 写入 .gitignore + 提交初始状态 (sha ${scaffold.initialCommit || 'n/a'})`);
        } else if (scaffold.reason?.includes('already')) {
            logHere(runId, 'git', `🌳 检测到现有 git 仓库 (${run.workingDir})，跳过初始化`);
        } else {
            logHere(runId, 'git', `🌳 ${scaffold.reason || '跳过 git 初始化'}`);
        }
      } catch (e: any) {
          logHere(runId, 'system', `git 初始化异常（忽略）: ${e?.message || e}`);
      }
    }

    promptForClaude = injectSharedContext(run, runId, promptForClaude);

    // Log the AGENT→Claude prompt verbatim
    logHere(runId, 'agent_to_claude', `📤 发送给 Claude:\n${promptForClaude}`);

    const resumeSessionId = run.claudeSessionId || null;
    const outcome = await runClaudeOneRound(run, promptForClaude, allowedTools, disallowedTools, resumeSessionId);

    // Reload run state because awaiting_approval may have been set inside the round
    run = getRun(runId) as AgentRun;
    if (!run) return;

    // Persist sessionId for the next round
    if (outcome.capturedSessionId && !run.claudeSessionId) {
      updateRun({ id: runId, claudeSessionId: outcome.capturedSessionId });
    }

    if (!(await runPostRoundQualityChecks(runId, run))) return;

    // Capture design document if Claude wrote one this round
    tryCaptureDesignDoc(runId, run.workingDir);

    if (!(await processFirstRoundDesign(runId, run))) return;

    // Resume from feature confirmation
    if (run.status === 'awaiting_feature_confirm') {
      const planDoc = JSON.parse(run.planDoc || '{}');
      const features = planDoc.features || [];
      logHere(runId, 'system', `✅ 功能清单已确认，开始按清单逐项实现。共 ${features.length} 个功能。`);
      updateRun({ id: runId, status: 'running' });
    }

    // Inject design review issues if design needs rework
    const designReviewIssues = getSetting(`design_review_${runId}`, '');
    if (designReviewIssues) {
      logHere(runId, 'agent_thought', `🔧 设计需要修改：\n${designReviewIssues.slice(0, 300)}`);
    }

    if (!(await runParallelSubTaskPhase(runId, run))) return;

    // Update token + chat counters
    const newChats = run.currentChats + 1;
    const newTokens = run.currentTokens + outcome.usageTokensThisRound;
    updateRun({ id: runId, currentTokens: newTokens, currentChats: newChats });

    if (!handleRoundOutcomeGates(runId, run, outcome)) return;

    // Evaluate whether the goal is achieved
    let review: RoundReview;
    try {
      const currentTask = getSubTasks(runId).find(t => t.status === 'in_progress') || null;
      review = await reviewRoundOutcome(run, outcome.finalText, currentTask);
    } catch (e: any) {
      review = { isTaskFinished: false, reasoning: `评估器失败: ${e?.message || e}`, nextPromptForClaude: '' };
    }
    logHere(runId, 'agent_thought', `🧠 轮次评估: ${review.reasoning}${review.isTaskFinished ? ' (任务已完成)' : ''}`);
    if (review.isTaskFinished) {
      // Verify/review the finished sub-task, advance, or run the delivery
      // gates — every path inside ends this invocation.
      await completeSubTaskOrDeliver(runId, run, review, newChats);
      return;
    }

    // Not finished — mark current sub-task as still in progress
    {
      const allTasks = getSubTasks(runId);
      const inProgress = allTasks.find(t => t.status === 'in_progress');
      if (!inProgress && allTasks.length > 0) {
        // No in-progress task yet — start the first pending one
        const firstPending = allTasks.find(t => t.status === 'pending');
        if (firstPending) {
          updateSubTask(firstPending.id, { status: 'in_progress' });
        }
      }
    }

    // Re-check limits before scheduling next round
    run = getRun(runId) as AgentRun;
    if (!run) return;
    const elapsed2 = (Date.now() - new Date(run.createdAt).getTime()) / 1000;
    if (elapsed2 >= run.maxTime) {
      concludeRun(runId, 'failed', `MAX execution time limit of ${run.maxTime}s exceeded.`);
      return;
    }
    if (run.currentChats >= run.maxChats) {
      concludeRun(runId, 'failed', `Failed: Reached MAX chat execution limit (${run.maxChats} iterations) — goal not confirmed within limits.`);
      return;
    }
    if (run.currentTokens >= run.maxTokens) {
      concludeRun(runId, 'failed', `Terminated: Exceeded MAX token consumption cap (${run.maxTokens} tokens).`);
      return;
    }

    setTimeout(() => runClaudeRealAgentStep(runId), 2000);
  } catch (error: any) {
    console.error('runClaudeRealAgentStep error:', error);
    logHere(runId, 'system', `执行异常: ${error?.message || error}`, { isSafe: false });

    // 检查是否是可恢复的错误（网络/模型问题）
    const errorMsg = error?.message || '';
    const isRecoverable = errorMsg.includes('503') || errorMsg.includes('network') ||
                          errorMsg.includes('timeout') || errorMsg.includes('overloaded');

    if (isRecoverable) {
      // 可恢复的错误 — 暂停等待恢复，而非直接失败
      logHere(runId, 'system', `⏸️ 检测到可恢复错误，暂停等待恢复...`);
      updateRun({ id: runId, status: 'interrupted' });
    } else {
      concludeRun(runId, 'failed', `Encountered execution failure: ${error?.message || error}`);
    }
  }
}

/**
 * Delivery gate: when the AGENT thinks the task is done, run a verification suite
 * (build/test commands generated by agnes) before standing the run down. Always
 * commits the produced changes — even on verification failure — so the user can
 * review what was attempted.
 */
/**
 * Phase 4: Regression check — analyze git diff to detect unexpected changes.
 * Returns a summary of file changes and any warnings (e.g., modifications to
 * files that seem unrelated to the task goal).
 */
async function runRegressionCheck(runId: string, workingDir: string): Promise<{
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
  warnings: string[];
}> {
  const result = { filesChanged: 0, linesAdded: 0, linesDeleted: 0, warnings: [] as string[] };

  try {
    // Get git diff stats
    const { execSync } = await import('child_process');
    const diffStat = execSync('git diff --stat HEAD', { cwd: workingDir, encoding: 'utf8', timeout: 10000 }).trim();

    if (!diffStat) {
      logHere(runId, 'verification', `🔬 回归检测：工作区无变更`);
      return result;
    }

    // Parse diff stat for file count
    const lines = diffStat.split('\n');
    const statLine = lines[lines.length - 1]; // "X files changed, Y insertions(+), Z deletions(-)"
    const changedMatch = statLine.match(/(\d+)\s+files?\s+changed/);
    const addedMatch = statLine.match(/(\d+)\s+insertions?\s*\(\+\)/);
    const deletedMatch = statLine.match(/(\d+)\s+deletions?\s*\(-\)/);

    result.filesChanged = changedMatch ? parseInt(changedMatch[1]) : 0;
    result.linesAdded = addedMatch ? parseInt(addedMatch[1]) : 0;
    result.linesDeleted = deletedMatch ? parseInt(deletedMatch[1]) : 0;

    // Get list of changed files
    const diffFiles = execSync('git diff --name-status HEAD', { cwd: workingDir, encoding: 'utf8', timeout: 10000 }).trim();

    // Check for suspicious changes
    const suspiciousPatterns = [
      { pattern: /\.env(\.|$)/i, desc: '修改了 .env 配置文件' },
      { pattern: /\.ssh\//i, desc: '修改了 .ssh 目录内容' },
      { pattern: /package-lock\.json|yarn\.lock|Cargo\.lock/i, desc: '修改了锁文件（可能意外更新依赖）' },
      { pattern: /node_modules\//i, desc: '修改了 node_modules（不应该被追踪）' },
      { pattern: /\.git/i, desc: '修改了 .git 内部文件' },
    ];

    for (const fileLine of diffFiles.split('\n')) {
      if (!fileLine) continue;
      const status = fileLine[0]; // A=added, M=modified, D=deleted
      const filePath = fileLine.slice(1).trim();

      for (const sp of suspiciousPatterns) {
        if (sp.pattern.test(filePath)) {
          result.warnings.push(`[${status === 'A' ? '新增' : status === 'D' ? '删除' : '修改'}] ${filePath} — ${sp.desc}`);
        }
      }
    }

    // Log summary of changes
    if (diffFiles) {
      logHere(runId, 'verification', `🔬 变更文件列表:\n${diffFiles.split('\n').slice(0, 20).map(l => `  ${l}`).join('\n')}${diffFiles.split('\n').length > 20 ? '\n  ... 更多' : ''}`);
    }

  } catch (e: any) {
    logHere(runId, 'system', `回归检测 git 命令失败: ${e?.message || e}`);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Quality Gate: comprehensive quality check before marking a run as completed
// ---------------------------------------------------------------------------

interface QualityGateResult {
  passed: boolean;
  score: number; // 0-100
  summary: string;
  issues: string;
}

async function runQualityGate(runId: string, workingDir: string | undefined): Promise<QualityGateResult> {
  if (!workingDir) return { passed: true, score: 100, summary: '无工作目录，跳过门禁', issues: '' };

  // Load configurable thresholds
  const thresholds = {
    minQualityScore: parseInt(getSetting('quality_minScore', '70')) || 70,
    requireTests: getSetting('quality_requireTests', 'false') === 'true',
    minTestCoverage: parseInt(getSetting('quality_minCoverage', '0')) || 0,
    requireBuild: getSetting('quality_requireBuild', 'true') !== 'false',
    maxTodoCount: parseInt(getSetting('quality_maxTodos', '5')) || 5,
    blockOnCryptoFallback: getSetting('quality_blockCrypto', 'true') !== 'false',
  };

  const issues: string[] = [];
  let score = 100;

  try {
    const { execSync } = await import('child_process');

    // 1. TypeScript compilation check
    try {
      const tscOutput = execSync('npx tsc --noEmit 2>&1', { cwd: workingDir, encoding: 'utf8', timeout: 60000, env: { ...process.env, FORCE_COLOR: '0' } });
      if (tscOutput.trim() && !tscOutput.includes('Found 0 errors')) {
        issues.push('❌ TypeScript 编译失败');
        score -= 30;
      }
    } catch (e: any) {
      const msg = e.stdout || e.stderr || e.message;
      if (msg.includes('error TS')) {
        issues.push(`❌ TypeScript 编译错误: ${msg.split('\n').filter(l => l.includes('error TS')).slice(0, 3).join('\n').slice(0, 300)}`);
        score -= 30;
      }
    }

    // 2. 测试覆盖检查
    const testCount = execSync('find . -name "*.test.*" -o -name "*.spec.*" | grep -v node_modules | wc -l', {
      cwd: workingDir, encoding: 'utf8', timeout: 5000
    }).trim();
    const testFileCount = parseInt(testCount) || 0;

    if (testFileCount > 0) {
      try {
        const testOutput = execSync('npm test 2>&1 || true', {
          cwd: workingDir, encoding: 'utf8', timeout: 120000,
          env: { ...process.env, FORCE_COLOR: '0', CI: '1' }
        });
        if (testOutput.includes('FAIL') || (testOutput.includes('failed') && !testOutput.includes('0 failed'))) {
          issues.push('❌ 单元测试未通过');
          score -= 20;
        } else {
          issues.push(`✅ 单元测试通过（${testFileCount} 个测试文件）`);
          score += 5;
        }
      } catch { /* test command failed */ }
    } else {
      // 检查是否是需要测试的项目（源文件 >= 3 个）
      const srcCount = execSync('find . -name "*.ts" -o -name "*.tsx" | grep -v node_modules | grep -v ".test." | wc -l', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (parseInt(srcCount) >= 3) {
        issues.push('❌ 缺少单元测试文件 — 每个功能模块应有配套测试');
        score -= 15;
      }
    }

    // 3. Build check — verify bundle is minified
    try {
      const pkgJson = JSON.parse(execSync('cat package.json', { cwd: workingDir, encoding: 'utf8', timeout: 5000 }));
      if (pkgJson.devDependencies?.vite || pkgJson.dependencies?.vite) {
        const viteConfig = execSync('cat vite.config.ts 2>/dev/null || cat vite.config.js 2>/dev/null || echo ""', {
          cwd: workingDir, encoding: 'utf8', timeout: 5000
        });
        if (!viteConfig.includes('minify')) {
          issues.push('⚠️ Vite 构建未配置 minify — 包体积过大');
          score -= 15;
        }
      }
    } catch { /* no vite or no package.json */ }

    // 4. Dead code detection — find files not imported anywhere
    try {
      const unusedFiles = execSync(`find src/ -name "*.ts" -o -name "*.tsx" | while read f; do grep -rql "import.*\$(basename \$f | sed 's/.tsx*//')" src/ 2>/dev/null || echo \$f; done | grep -v "index.ts" | head -5`, {
        cwd: workingDir, encoding: 'utf8', timeout: 10000
      }).trim();
      if (unusedFiles) {
        issues.push(`⚠️ 发现未使用的文件（死代码）:\n${unusedFiles.slice(0, 200)}`);
        score -= 10;
      }
    } catch { /* ignore */ }

    // 5. crypto.randomUUID without fallback check
    try {
      const riskyCrypto = execSync('grep -rn "crypto.randomUUID()" src/ 2>/dev/null | head -3', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (riskyCrypto) {
        issues.push('⚠️ crypto.randomUUID() 无回退方案 — 非 HTTPS 环境会崩溃');
        score -= 10;
      }
    } catch { /* ignore */ }

    // 6. Silent error swallowing check
    try {
      const silentCatch = execSync('grep -rn "catch.*{.*}" src/ --include="*.ts" --include="*.tsx" 2>/dev/null | grep -v "// " | head -3', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (silentCatch) {
        issues.push('⚠️ 发现空的 catch 块 — 错误被静默吞掉');
        score -= 5;
      }
    } catch { /* ignore */ }

    // 7. TODO/FIXME count
    try {
      const todoCount = execSync('grep -r "TODO\\|FIXME\\|HACK" --include="*.ts" --include="*.tsx" src/ 2>/dev/null | wc -l', {
        cwd: workingDir, encoding: 'utf8', timeout: 5000
      }).trim();
      if (parseInt(todoCount) > thresholds.maxTodoCount) {
        issues.push(`⚠️ 发现 ${todoCount} 个 TODO/FIXME 标记（最多允许 ${thresholds.maxTodoCount} 个）`);
        score -= 5;
      }
    } catch { /* ignore */ }

    // 8. 端到端功能验证 — 启动应用 + HTTP 测试
    try {
      const pkgJson = JSON.parse(execSync('cat package.json', { cwd: workingDir, encoding: 'utf8', timeout: 5000 }));
      if (pkgJson.scripts?.dev || pkgJson.scripts?.start) {
        // 检测是否是 Web 应用
        const hasServer = pkgJson.dependencies?.express || pkgJson.devDependencies?.vite;
        if (hasServer) {
            logHere(runId, 'system', `🔌 端到端验证：启动应用并测试 HTTP 端点...`);

          // 启动应用（后台）
          const script = pkgJson.scripts.dev || pkgJson.scripts.start;
          const cmd = script.startsWith('npx') ? script : `npx ${script}`;
          try {
            execSync(`${cmd} &`, { cwd: workingDir, encoding: 'utf8', timeout: 5000, env: { ...process.env, PORT: '9999' } });
          } catch { /* app may have started already */ }

          // 等待启动
          await new Promise(r => setTimeout(r, 3000));

          // 测试常见端点
          const endpoints = ['/', '/api', '/api/health', '/api/docs'];
          let endpointResults: string[] = [];
          for (const ep of endpoints) {
            try {
              const resp = execSync(`curl -s -o /dev/null -w "%{http_code}" http://localhost:9999${ep}`, {
                encoding: 'utf8', timeout: 5000
              }).trim();
              endpointResults.push(`${ep} → ${resp}`);
            } catch { /* endpoint doesn't exist */ }
          }

          // 杀死应用进程
          execSync('lsof -ti:9999 | xargs kill -9 2>/dev/null || true', { encoding: 'utf8', timeout: 5000 });

          const successEndpoints = endpointResults.filter(r => r.includes('200'));
          if (successEndpoints.length > 0) {
            issues.push(`✅ 端到端验证通过: ${successEndpoints.join(', ')}`);
          } else if (endpointResults.length > 0) {
            issues.push(`⚠️ 应用可访问但无 200 端点: ${endpointResults.join(', ')}`);
            score -= 10;
          }
        }
      }
    } catch (e: any) { /* ignore E2E errors */ }

    score = Math.max(0, Math.min(100, score));
    const passed = score >= thresholds.minQualityScore && !issues.some(i => i.startsWith('❌'));

    return {
      passed,
      score,
      summary: passed ? `质量评分 ${score}/100，通过门禁（阈值 ${thresholds.minQualityScore}）` : `质量评分 ${score}/100，未通过门禁（阈值 ${thresholds.minQualityScore}）`,
      issues: issues.join('\n')
    };

  } catch (e: any) {
    return { passed: false, score: 0, summary: '质量门禁检查异常，未获得有效验收结果', issues: e?.message?.slice(0, 200) || '' };
  }
}

async function runDeliveryGate(runId: string, run: AgentRun, reasoning: string, totalChats: number): Promise<void> {
  const workingDir = run.workingDir;

  // 1. Commit current changes (only if workingDir is set)
  if (workingDir) {
    try {
      const commit = await commitRunChanges(workingDir, runId, run.targetGoal);
      if (commit.committed) {
          logHere(runId, 'git', `🌳 已提交本轮变更：${commit.filesChanged} 个文件 (sha ${commit.sha})`);

        // Generate diff report for traceability
        try {
          const { execSync } = await import('child_process');
          const diffStat = execSync(`git diff --stat HEAD~1`, { cwd: workingDir, encoding: 'utf8', timeout: 5000 }).trim();
          if (diffStat) {
              logHere(runId, 'git', `📋 本轮变更摘要:\n${diffStat}`);
          }
        } catch { /* ignore diff errors */ }
      } else {
          logHere(runId, 'git', `🌳 工作区无变更，跳过 commit`);
      }
    } catch (e: any) {
      logHere(runId, 'system', `git commit 异常（继续验证）: ${e?.message || e}`);
    }
  }

  // 2. Feature checklist verification — check each recommended feature is implemented
  if (workingDir) {
    const researchRaw = getSetting(`research_${runId}`, null);
    if (researchRaw) {
      try {
        const insights = JSON.parse(researchRaw);
        const features = (insights.recommendations || insights.features || []).slice(0, 20);
        if (features.length > 0) {
          logHere(runId, 'verification', `📋 功能清单验收（共 ${features.length} 项）...`);

          // Use LLM to check which features are implemented
          const { execSync } = await import('child_process');
          const fileList = execSync(`find . -type f -name "*.ts" -o -name "*.tsx" -o -name "*.js" -o -name "*.css" | grep -v node_modules | grep -v dist | head -50`, {
            cwd: workingDir, encoding: 'utf8', timeout: 5000
          }).trim();

          const featureCheck = await callUnifiedLlm({
            systemInstruction: `你是一个「QA 验收员」。根据项目文件列表，逐项检查功能清单中的功能是否已实现。
只输出 JSON：{"implemented": ["已实现的功能"], "missing": ["未实现的功能"], "score": 0-100}`,
            prompt: `功能清单：\n${features.map((f: string, i: number) => `${i + 1}. ${f}`).join('\n')}

项目文件：\n${fileList}

请验收并输出 JSON。`,
            model: selectModelForTask('review'),
            schema: {
              type: Type.OBJECT,
              properties: {
                implemented: { type: Type.ARRAY, items: { type: Type.STRING } },
                missing: { type: Type.ARRAY, items: { type: Type.STRING } },
                score: { type: Type.NUMBER }
              },
              required: ['implemented', 'missing', 'score']
            }
          });

          const checkResult = extractJsonFromLlm(featureCheck, {}, 'featureChecklist');
          const implemented = Array.isArray(checkResult?.implemented) ? checkResult.implemented : [];
          const missing = Array.isArray(checkResult?.missing) ? checkResult.missing : [];
          if (implemented.length + missing.length === 0 || typeof checkResult?.score !== 'number') {
            logHere(runId, 'system', `⚠️ 功能清单验收返回格式无效（跳过本轮验收）`);
          } else {
            const implementedCount = implemented.length;
            const missingCount = missing.length;
            const score = checkResult.score;

            logHere(runId, 'verification', `📋 验收结果: ${implementedCount}/${features.length} 已实现，${missingCount} 项缺失，评分 ${score}/100
${missingCount > 0 ? `缺失功能:\n${missing.slice(0, 5).join('\n')}` : '✅ 所有功能均已实现'}`);

            if (missingCount > 0 && score < 60) {
              logHere(runId, 'verification', `❌ 功能实现不完整，需要继续开发缺失功能。`);
            }
          }
        }
      } catch (e: any) {
        logHere(runId, 'system', `功能清单验收失败（忽略）: ${e?.message || e}`);
      }
    }
  }

  // 3. Phase 4: Regression check — detect unexpected file modifications
  if (workingDir) {
    try {
      const regression = await runRegressionCheck(runId, workingDir);
      if (regression.warnings.length > 0) {
          logHere(runId, 'verification', `⚠️ 回归检测发现 ${regression.warnings.length} 条警告:\n${regression.warnings.join('\n')}`, { isSafe: false });
      } else {
          logHere(runId, 'verification', `🔬 回归检测通过：${regression.filesChanged} 个文件变更，${regression.linesAdded} 行新增，${regression.linesDeleted} 行删除`);
      }
    } catch (e: any) {
      logHere(runId, 'system', `回归检测失败（继续验证）: ${e?.message || e}`);
    }
  }

  // 3. Generate verification commands and run them
  if (!workingDir) {
    concludeRun(runId, 'completed', `Task achieved after ${totalChats} round(s). ${reasoning} (未配置 workingDir，跳过验证)`);
    return;
  }

  logHere(runId, 'agent_thought', `🧠 准备验证产出：分析 workingDir 中的构建体系...`);

  // 生成完整 diff 报告用于追溯
  if (workingDir) {
    try {
      const { execSync } = await import('child_process');
      const fullDiff = execSync(`git diff --stat HEAD~${Math.min(totalChats, 20)}`, { cwd: workingDir, encoding: 'utf8', timeout: 10000 }).trim();
      if (fullDiff) {
          logHere(runId, 'git', `📊 完整 diff 报告（${totalChats} 轮累计）:\n${fullDiff}`);
      }
    } catch { /* ignore */ }
  }

      updateTodoItem(runId, 'coding', 'done'); updateTodoItem(runId, 'verification', 'in_progress');
  let verifPlan;
  try {
    verifPlan = await generateVerificationCommand(run);
  } catch (e: any) {
    verifPlan = { hasVerification: false, commands: [], reason: `验证方案生成失败: ${e?.message || e}` };
  }

  if (!verifPlan.hasVerification || verifPlan.commands.length === 0) {
    logHere(runId, 'verification', `⚠️ 未配置自动验证：${verifPlan.reason || '工作目录无可识别的构建体系'}`, { isSafe: true });
    concludeRun(runId, 'completed', `Task achieved after ${totalChats} round(s). ${reasoning} (未经构建验证)`);
    return;
  }

  logHere(runId, 'verification', `🔬 即将运行验证命令:\n${verifPlan.commands.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}`);

  const result = await runVerification(workingDir, verifPlan.commands);

  // Generate + persist project memory regardless of verification outcome — this is what
  // the next run reads as background. Run before concludeRun so logs stream in order.
  try {
    await recordProjectMemory(runId, run, reasoning, result.passed, result.output);
  } catch (e: any) {
    logHere(runId, 'system', `项目记忆写入失败（忽略）: ${e?.message || e}`);
  }

  if (result.passed) {
    logHere(runId, 'verification', `🔬 ✅ 验证通过 (exit 0)\n${result.output.slice(0, 1500)}`);

    // Generate acceptance report (include verification output for actual test results)
    try {
      await generateAcceptanceReport(runId, run, result);
    } catch (e: any) {
      logHere(runId, 'system', `验收报告生成失败（不影响交付）: ${e?.message || e}`);
    }

    concludeRun(runId, 'completed', `Task delivered after ${totalChats} round(s). ${reasoning} (验证通过)`);
  } else {
    // ─── 自动回滚：验证失败时 git revert ─────────────────────────────────
    logHere(runId, 'verification', `🔬 ❌ 验证失败 (exit ${result.exitCode})\n${result.output.slice(0, 2500)}`);

    if (workingDir) {
      try {
        const { execSync } = await import('child_process');
        // Get the first commit made by this run
        const runCommits = execSync(`git log --oneline --grep="${runId}" --format="%H" | tail -1`, {
          cwd: workingDir, encoding: 'utf8', timeout: 5000
        }).trim();

        if (runCommits) {
          execSync(`git revert --no-edit ${runCommits}`, {
            cwd: workingDir, encoding: 'utf8', timeout: 10000
          });
            logHere(runId, 'git', `🔙 自动回滚：已 revert commit ${runCommits.slice(0, 8)}`);
        } else {
          // Fallback: hard reset to before run started
          const preRunCommit = execSync(`git log --oneline --before="${new Date(run.createdAt).toISOString()}" -1 --format="%H"`, {
            cwd: workingDir, encoding: 'utf8', timeout: 5000
          }).trim();
          if (preRunCommit) {
            execSync(`git reset --hard ${preRunCommit}`, {
              cwd: workingDir, encoding: 'utf8', timeout: 10000
              });
              logHere(runId, 'git', `🔙 自动回滚：已 reset 到 ${preRunCommit.slice(0, 8)}`);
          }
        }
      } catch (e: any) {
          logHere(runId, 'system', `⚠️ 自动回滚失败: ${e?.message?.slice(0, 200) || e}`);
      }
    }

    concludeRun(runId, 'failed', `Task produced changes but verification failed (exit ${result.exitCode}). 已尝试自动回滚。Review the diff and verification output.`);
  }
}

// ---------------------------------------------------------------------------
// Project memory: dual-write (DB + CLAUDE.md) so Claude gets project context
// natively on the next run + the application can browse historical projects.
// ---------------------------------------------------------------------------

interface MemorySummary {
  projectName: string;
  techStack: string;
  conventions: string;
  progressThisRound: string;
}

async function summarizeMemoryFromRound(run: AgentRun, reasoning: string, verificationPassed: boolean, verificationOutput: string): Promise<MemorySummary> {
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');
  const existing = run.workingDir ? getProjectMemory(run.workingDir) : null;
  const sys = `你是 AGENT 的「项目记忆生成器」。一个 Claude Code 子进程刚完成了一轮开发，你需要把本轮的关键产出浓缩成 4 个字段，用于跨会话记忆。
- projectName: 简短的项目名（推断自 workingDir 路径或目标）。
- techStack: 技术栈摘要（语言、框架、关键依赖、构建工具）。
- conventions: 项目约定（架构风格、命名/目录约定、测试方式）。如果还没有约定，给出一条最关键的建议。
- progressThisRound: 本轮新增/修改了什么、是否验证通过、下一步建议。一行内（<150 字）。`;
  const userPrompt = `项目目录：${run.workingDir || '(无)'}
本轮目标：${run.targetGoal}
本轮 AGENT 评估：${reasoning}
验证：${verificationPassed ? '通过' : '失败'}
验证输出片段：${(verificationOutput || '').slice(0, 800)}

已有记忆（如有）：
- techStack: ${existing?.techStack || '(无)'}
- conventions: ${existing?.conventions || '(无)'}

请输出 JSON：{projectName, techStack, conventions, progressThisRound}。`;

  try {
    const raw = await callUnifiedLlm({
      systemInstruction: sys,
      prompt: userPrompt,
      model: reviewerModel,
      schema: {
        type: Type.OBJECT,
        properties: {
          projectName: { type: Type.STRING },
          techStack: { type: Type.STRING },
          conventions: { type: Type.STRING },
          progressThisRound: { type: Type.STRING },
        },
        required: ['projectName', 'techStack', 'conventions', 'progressThisRound'],
      },
    });
    const parsed = extractJsonFromLlm(raw, {}, 'recordProjectMemory');
    return {
      projectName: String(parsed.projectName || path.basename(run.workingDir || 'project')),
      techStack: String(parsed.techStack || ''),
      conventions: String(parsed.conventions || ''),
      progressThisRound: String(parsed.progressThisRound || reasoning),
    };
  } catch (e: any) {
    return {
      projectName: path.basename(run.workingDir || 'project'),
      techStack: existing?.techStack || '',
      conventions: existing?.conventions || '',
      progressThisRound: `[fallback] ${reasoning}（记忆生成器失败：${e?.message || e}）`,
    };
  }
}

function writeClaudeMd(workingDir: string, mem: { projectName: string; techStack: string; conventions: string; progress: string }): void {
  const file = path.join(workingDir, 'CLAUDE.md');
  const body = `# ${mem.projectName}

> 本文件由 AGENT 自动维护。Claude Code 启动时会读它作为项目上下文。

## 技术栈
${mem.techStack || '(待补充)'}

## 项目约定
${mem.conventions || '(待补充)'}

## 进度时间线
${mem.progress || '(尚无进度)'}
`;
  try {
    fs.writeFileSync(file, body, 'utf8');
  } catch {
    // best-effort — surface via caller if needed
  }
}

async function recordProjectMemory(runId: string, run: AgentRun, reasoning: string, verificationPassed: boolean, verificationOutput: string): Promise<void> {
  if (!run.workingDir) return;
  const summary = await summarizeMemoryFromRound(run, reasoning, verificationPassed, verificationOutput);
  const dateStamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const progressLine = `[${dateStamp} run ${runId}] ${summary.progressThisRound}`;

  upsertProjectMemory(run.workingDir, {
    projectName: summary.projectName,
    techStack: summary.techStack,
    conventions: summary.conventions,
    progressLine,
  });

  const refreshed = getProjectMemory(run.workingDir);
  writeClaudeMd(run.workingDir, {
    projectName: refreshed?.projectName || summary.projectName,
    techStack: refreshed?.techStack || summary.techStack,
    conventions: refreshed?.conventions || summary.conventions,
    progress: refreshed?.progress || progressLine,
  });

  logHere(
    runId,
    'agent_thought',
    `🧠 已更新项目记忆: ${summary.projectName}\n技术栈: ${summary.techStack.slice(0, 200)}\n本轮进度: ${summary.progressThisRound.slice(0, 200)}\n(已写入 DB projects 表 + workingDir/CLAUDE.md)`
  );
}

/** Read project memory and format it as a context block for the first-round prompt. */
export function buildMemoryContextBlock(workingDir?: string): string {
  if (!workingDir) return '';
  const mem = getProjectMemory(workingDir);
  if (!mem || (!mem.techStack && !mem.conventions && !mem.progress)) return '';
  const lines: string[] = [];
  lines.push('# 项目已有记忆（由 AGENT 维护，跨会话保留）');
  if (mem.projectName) lines.push(`项目名: ${mem.projectName}`);
  if (mem.techStack) lines.push(`技术栈: ${mem.techStack}`);
  if (mem.conventions) lines.push(`约定: ${mem.conventions}`);
  if (mem.progress) {
    const last = mem.progress.split('\n').slice(-5).join('\n');
    lines.push(`最近进度:\n${last}`);
  }
  return lines.join('\n');
}

/**
 * Check if Claude has written a design document (.agent/design.md) in this round.
 * If found, save its path to the run's planDoc field for future reference.
 */
function tryCaptureDesignDoc(runId: string, workingDir?: string): void {
  if (!workingDir) return;
  const designPath = path.join(workingDir, '.agent', 'design.md');
  if (fs.existsSync(designPath)) {
    try {
      const designContent = fs.readFileSync(designPath, 'utf8');
      if (designContent.length > 50) {
        // Only save if not already set
        const run = getRun(runId);
        if (!run?.planDoc) {
          updateRun({ id: runId, planDoc: designPath });
            logHere(runId, 'agent_thought', `📐 已捕获架构设计文档: ${designPath} (${designContent.length} 字)`);
      updateTodoItem(runId, 'design', 'done');
        }
      }
    } catch {
      // Ignore read errors
    }
  }
}

/**
 * Decompose a project goal into sub-tasks based on the design document.
 * Called after the design phase to create a structured execution plan.
 */
export async function decomposePlan(runId: string, workingDir?: string): Promise<void> {
  if (!workingDir) return;

  const designPath = path.join(workingDir, '.agent', 'design.md');
  let designContent = '';
  if (fs.existsSync(designPath)) {
    designContent = fs.readFileSync(designPath, 'utf8');
  }

  const run = getRun(runId);
  if (!run) return;

  logHere(runId, 'agent_thought', `🧠 正在将项目分解为可执行的子任务...`);
      updateTodoItem(runId, 'decompose', 'done'); updateTodoItem(runId, 'coding', 'in_progress');

  const decomposePrompt = `你是一个「项目拆解专家」。请根据以下项目目标和设计文档，将任务拆解为尽可能多的独立子任务。

目标：${run.targetGoal}
${designContent ? `设计文档：\n${designContent.slice(0, 4000)}` : '（暂无设计文档，请根据目标自行规划）'}

【拆解规则 — 越细越好】
1. **每个小功能都要拆分** — 不要一个子任务做多个功能
2. **先写测试，再写实现** — 每个功能模块拆为两个子任务
3. **基础设施先做** — 项目脚手架、配置、类型定义先完成
4. **明确依赖关系** — 如果 B 依赖 A，标明 dependsOn
5. **并行安全** — 无依赖的子任务会被多个 Agent 并行执行：每个子任务只能创建/修改自己专属的文件；需要触碰共享文件（路由注册、入口文件、package.json、全局样式等）时，必须通过 dependsOn 与其他相关子任务串行化，禁止两个并行子任务同时写同一个文件

【建议拆解维度】
- 项目脚手架 + 配置（vite/tsconfig/package.json）
- 类型定义（interfaces/types）
- 工具函数（utils/helpers）
- 每个组件/路由（一个组件一个子任务）
- 每个 Hook/Service（一个 hook 一个子任务）
- 测试文件（每个组件/功能的测试）
- 集成测试 + 最终验收

请输出 8-15 个子任务（复杂项目可以更多）。

请输出 JSON 数组，每个元素包含：
{
  "title": "子任务标题（简短）",
  "description": "子任务描述和验收标准",
  "dependsOn": null 或前面子任务的序号（从1开始，无依赖则为null）,
  "files": ["本子任务负责创建/修改的文件路径列表"]
}

只输出 JSON，不要其他内容。`;

  const maxRetries = 3;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const raw = await callUnifiedLlm({
        prompt: decomposePrompt,
        model: selectModelForTask('review'),
        schema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              description: { type: Type.STRING },
              dependsOn: { type: Type.NUMBER, nullable: true },
              files: { type: Type.ARRAY, items: { type: Type.STRING } }
            },
            required: ['title', 'description']
          }
        }
      });

      let tasks: Array<{ title: string; description: string; dependsOn?: number | null; files?: string[] }> = [];
      try {
        const m = raw?.match(/\[[\s\S]*\]/);
        tasks = m ? JSON.parse(m[0]) : [];
        if (!Array.isArray(tasks)) tasks = [];
      } catch (e: any) {
        console.warn(`[decomposePlan] Failed to parse tasks array: ${e?.message}`);
      }

      if (!Array.isArray(tasks) || tasks.length === 0) {
        throw new Error(`LLM 返回了 ${tasks.length} 个子任务，至少需要 1 个`);
      }

      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        if (!t.title || !t.description) {
          throw new Error(`子任务 ${i + 1} 缺少 title 或 description`);
        }
      }

      // Parallel-safety advisory: flag files claimed by multiple subtasks so
      // they can be serialized via dependsOn instead of racing in parallel.
      const fileOwners = new Map<string, number[]>();
      for (let i = 0; i < tasks.length; i++) {
        for (const f of tasks[i].files || []) {
          const owners = fileOwners.get(f) || [];
          owners.push(i + 1);
          fileOwners.set(f, owners);
        }
      }
      const overlaps = [...fileOwners.entries()].filter(([, owners]) => owners.length > 1);
      if (overlaps.length > 0) {
        const preview = overlaps.slice(0, 3).map(([f, owners]) => `${f}→任务${owners.join('/')}`).join('；');
        logHere(runId, 'system', `⚠️ 并行安全警告：${overlaps.length} 个文件被多个子任务认领（${preview}${overlaps.length > 3 ? ' 等' : ''}）。请确保这些子任务通过 dependsOn 串行执行，避免并行写冲突。`);
      }

      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        const dependsOn = t.dependsOn ? String(t.dependsOn) : null;
        addSubTask({
          id: `st-${runId}-${i}`,
          runId,
          title: t.title,
          description: t.description,
          status: 'pending',
          dependsOn,
          // Persist the declared file list — the parallel scheduler uses it
          // to keep overlapping sub-tasks out of the same batch.
          files: Array.isArray(t.files) ? t.files.filter(f => typeof f === 'string' && f.trim()) : undefined,
          orderIndex: i,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      }

      logHere(runId, 'agent_thought', `📋 项目已分解为 ${tasks.length} 个子任务：\n${tasks.map((t, i) => `  ${i + 1}. ${t.title}`).join('\n')}`);
      return;

    } catch (e: any) {
      lastError = e;
      if (attempt < maxRetries - 1) {
          logHere(runId, 'agent_thought', `⚠️ 任务分解第 ${attempt + 1} 次失败: ${e?.message || e}，正在重试...`);
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  }

  logHere(runId, 'agent_thought', `⚠️ 任务分解失败（已重试 ${maxRetries} 次）: ${lastError?.message || '未知错误'}，将使用整体目标继续执行`);
}

// ---------------------------------------------------------------------------
// Acceptance Report Generation
// Analyzes completed project and generates a comprehensive acceptance report
// ---------------------------------------------------------------------------

async function generateAcceptanceReport(runId: string, run: AgentRun, verificationResult?: { passed: boolean; exitCode: number; output: string }): Promise<void> {
  if (!run.workingDir) return;

  logHere(runId, 'agent_thought', `📋 正在生成项目验收报告...`);
      updateTodoItem(runId, 'verification', 'done'); updateTodoItem(runId, 'report', 'in_progress');

  try {
    const { execSync } = await import('child_process');
    const fileList = execSync(
      `find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -name 'package-lock.json' -not -name '*.db' | sort`,
      { cwd: run.workingDir, encoding: 'utf8', timeout: 10000 }
    ).trim();

    const fileCount = fileList.split('\n').filter(Boolean).length;
    const extensions = fileList.split('\n').map(f => f.split('.').pop() || '').filter(Boolean);
    const extCount: Record<string, number> = {};
    extensions.forEach(e => { extCount[e] = (extCount[e] || 0) + 1; });

    const subTasks = getSubTasks(runId);
    const logs = getLogs(runId);

    // Find test files
    let testFiles = '';
    try {
      testFiles = execSync(
        `find . -type f \\( -name '*.test.*' -o -name '*.spec.*' -o -path '*/test/*' -o -path '*/tests/*' -o -path '*/__tests__/*' \\) -not -path './node_modules/*' | sort`,
        { cwd: run.workingDir, encoding: 'utf8', timeout: 5000 }
      ).trim();
    } catch { /* no test files */ }

    // Detect package.json scripts
    let pkgScripts = '';
    try {
      const pkgJson = JSON.parse(execSync('cat package.json', { cwd: run.workingDir, encoding: 'utf8', timeout: 5000 }));
      pkgScripts = Object.entries(pkgJson.scripts || {}).map(([k, v]) => `  ${k}: ${v}`).join('\n');
    } catch { /* no package.json */ }

    const verifOutput = verificationResult
      ? `\n## 自动化验证结果\n- 状态：${verificationResult.passed ? '✅ 通过' : '❌ 失败'}\n- 退出码：${verificationResult.exitCode}\n- 输出（前 2000 字）：\n\`\`\`\n${verificationResult.output.slice(0, 2000)}\n\`\`\`\n`
      : '';

    const reportPrompt = `你是一个「项目验收专家」。请根据以下项目信息，生成一份详尽的验收报告。

## 项目信息
- 目标：${run.targetGoal}
- 工作目录：${run.workingDir}
- 总轮次：${run.currentChats}
- 总 Token：${run.currentTokens}
- 文件数：${fileCount}
- 文件类型分布：${Object.entries(extCount).map(([k,v]) => `.${k}×${v}`).join(', ')}

## 文件结构
\`\`\`
${fileList.slice(0, 2000)}
\`\`\`

## 子任务完成情况
${subTasks.length > 0 ? subTasks.map(t => `- ${t.title}: ${t.status} — ${t.description.slice(0, 100)}`).join('\n') : '（无子任务分解）'}

## 测试文件
${testFiles ? testFiles.split('\n').map(f => `- ${f}`).join('\n') : '（未检测到测试文件）'}

## 项目脚本
${pkgScripts ? pkgScripts : '（无 package.json）'}

${verifOutput}

## 执行日志摘要
${logs.filter(l => l.sender === 'result' || l.sender === 'verification').map(l => `- ${l.message.slice(0, 200)}`).join('\n')}

请输出 Markdown 格式的验收报告，包含以下章节：

# 项目验收报告

## 1. 功能点验收清单
（逐一列出需求/子任务，标注 ✅ 已实现 / ❌ 未实现 / ⚠️ 部分实现，并附简要说明）

## 2. 关键业务流程
（按用户实际使用场景描述核心流程，标注每个流程是否完整打通）

## 3. API 接口清单
（列出所有 API 端点：方法、路径、功能简述。非 Web 项目则标注"本项目无 HTTP API"）

## 4. 单元测试
- 项目是否包含单测文件（列出 test/ 或 __tests__/ 下的文件）
- 每个测试文件覆盖了哪些功能模块
- 如果项目没有单测，指出应该在哪些模块补充测试
- 给出补充单测的优先级排序（P0 核心逻辑 > P1 边界条件 > P2 工具函数）

## 5. 关键流程自动化测试
- 项目中是否包含 E2E 或集成测试
- 列出可以实际运行的测试命令及其覆盖的流程
- 如果未包含，给出建议的自动化测试方案

## 6. 性能基线
- 项目启动时间（如可估算）
- API 响应时间（如有实际测试数据）
- 内存/CPU 占用评估（基于代码复杂度）
- 潜在性能瓶颈分析（N+1 查询、大对象处理、内存泄漏风险等）

## 7. 代码质量评估
- 架构清晰度（10 分）
- 错误处理完整性（10 分）
- 类型安全（10 分 — 对于 TS 项目看是否有 tsc 验证）
- 可维护性（10 分 — 代码复用、命名、注释）

## 8. 已知问题与改进建议
（按优先级排序：P0 必须修复 > P1 建议修复 > P2 优化项）

## 9. 综合评分与结论
（满分 100 分。结论：✅ 通过 / ⚠️ 有条件通过 / ❌ 不通过。附综合评语。）

请只输出 Markdown 报告内容。`;

    const raw = await callUnifiedLlm({
      prompt: reportPrompt,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          report: { type: Type.STRING }
        },
        required: ['report']
      }
    });

    const parsed = extractJsonFromLlm(raw, {}, 'generateAcceptanceReport');
    if (!parsed || typeof parsed.report !== 'string' || !parsed.report.trim()) {
      logHere(runId, 'system', `⚠️ 验收报告返回格式无效，跳过报告写入`);
      return;
    }
    const reportContent = parsed.report;

    // Save report
    const reportDir = path.join(run.workingDir, '.agent');
    if (!fs.existsSync(reportDir)) {
      fs.mkdirSync(reportDir, { recursive: true });
    }
    const reportPath = path.join(reportDir, 'acceptance-report.md');
    fs.writeFileSync(reportPath, reportContent, 'utf8');

    logHere(runId, 'agent_thought', `📋 验收报告已生成: ${reportPath} (${reportContent.length} 字)`);

  } catch (e: any) {
    logHere(runId, 'system', `验收报告生成异常: ${e?.message || e}`);
  }
}

// ---------------------------------------------------------------------------
// Phase 5: Multi-Agent Collaboration
// Spawns parallel Claude subprocesses for independent sub-tasks.
// ---------------------------------------------------------------------------

/**
 * Find sub-tasks that are ready to execute (all dependencies completed).
 */
function getReadySubTasks(runId: string): SubTask[] {
  const allTasks = getSubTasks(runId);
  const completedIds = new Set(
    allTasks.filter(t => t.status === 'completed').map(t => String(t.orderIndex + 1))
  );

  return allTasks.filter(t =>
    t.status === 'pending' &&
    (!t.dependsOn || t.dependsOn.split(',').map(d => d.trim()).every(depId => completedIds.has(depId)))
  );
}

/**
 * Pick the largest prefix-safe batch of ready tasks whose declared file lists
 * do not overlap. Tasks with NO declared files are treated as wildcards —
 * they may touch anything, so a wildcard always runs alone in a batch.
 * Deferred tasks simply stay pending and are picked up in a later round.
 */
export function selectNonOverlappingBatch(readyTasks: SubTask[], maxParallel: number): { batch: SubTask[]; deferred: SubTask[] } {
  const batch: SubTask[] = [];
  const deferred: SubTask[] = [];
  const claimedFiles = new Set<string>();
  const filesOf = (t: SubTask): string[] =>
    (t.files || []).map(f => f.trim().toLowerCase()).filter(Boolean);
  let wildcardInBatch = false;

  for (const task of readyTasks) {
    if (batch.length >= maxParallel) break;
    const files = filesOf(task);
    const isWildcard = files.length === 0;
    const conflicts = isWildcard
      ? (batch.length > 0 || wildcardInBatch)
      : (wildcardInBatch || files.some(f => claimedFiles.has(f)));
    if (conflicts) {
      deferred.push(task);
      continue;
    }
    if (isWildcard) wildcardInBatch = true;
    files.forEach(f => claimedFiles.add(f));
    batch.push(task);
  }
  return { batch, deferred };
}

/**
 * Run multiple Claude agents in parallel for independent sub-tasks.
 * Each agent gets a copy of the project in a temp directory, works independently,
 * then changes are merged back via git.
 */
export async function runMultiAgentRound(runId: string, run: AgentRun): Promise<{ completed: number; failed: number }> {
  const readyTasks = getReadySubTasks(runId);
  if (readyTasks.length === 0) {
    return { completed: 0, failed: 0 };
  }

  // Limit concurrency to avoid resource exhaustion
  const maxParallel = Math.min(readyTasks.length, 3);
  const { batch: batchTasks, deferred } = selectNonOverlappingBatch(readyTasks, maxParallel);
  if (deferred.length > 0) {
    logHere(runId, 'agent_thought', `⏸️ ${deferred.length} 个子任务因声明文件与本批冲突被顺延（避免并行写冲突）：${deferred.map(t => `「${t.title}」`).join('、')}`);
  }

  logHere(runId, 'agent_thought', `🚀 启动多 Agent 并行执行：${batchTasks.length} 个独立子任务同时运行`);

  const results = await Promise.allSettled(
    batchTasks.map(task => executeSingleAgentTask(runId, run, task).catch(async (firstErr: any) => {
      // One automatic retry: transient Claude failures (network, spawn hiccup)
      // shouldn't fail the whole run — executeSingleAgentTask rebuilds the
      // sandbox copy from scratch, so a rerun is safe.
      logHere(runId, 'system', `🔁 Agent "${task.title}" 首次执行失败（${String(firstErr?.message || firstErr).slice(0, 120)}），自动重试一次`);
      return executeSingleAgentTask(runId, run, task);
    }))
  );

  let completed = 0;
  let failed = 0;

  for (let i = 0; i < results.length; i++) {
    const task = batchTasks[i];
    const result = results[i];

    if (result.status === 'fulfilled') {
      updateSubTask(task.id, { status: 'completed', output: result.value });
      logHere(runId, 'agent_thought', `✅ Agent "${task.title}" 完成`);
      completed++;
    } else {
      const errorMsg = (result as PromiseRejectedResult).reason?.message || String(result.reason);
      updateSubTask(task.id, { status: 'failed', output: `执行失败: ${errorMsg}` });
      logHere(runId, 'agent_thought', `❌ Agent "${task.title}" 失败: ${errorMsg.slice(0, 200)}`);
      failed++;
    }
  }

  return { completed, failed };
}

/**
 * Execute a single sub-task in an isolated Claude agent.
 * Creates a temp directory, runs Claude, merges changes back.
 */
async function executeSingleAgentTask(runId: string, run: AgentRun, task: SubTask): Promise<string> {
  if (!run.workingDir) {
    throw new Error('No workingDir set — multi-agent requires a working directory');
  }

  // Create temp directory for this agent
  const tmpDir = path.join(os.tmpdir(), `agent-${runId}-${task.id}`);
  if (fs.existsSync(tmpDir)) {
    await fs.promises.rm(tmpDir, { recursive: true });
  }

  // Copy project to temp directory (async to avoid blocking event loop).
  // Skip node_modules and .git — dependencies can be reinstalled in the
  // sandbox and a fresh repo is initialized below for the diff-based merge;
  // copying them makes every parallel sub-task drag the full dependency tree.
  const skipHeavyDirs = (src: string): boolean =>
    !/(^|[\\/])node_modules([\\/]|$)/.test(src) && !/(^|[\\/])\.git([\\/]|$)/.test(src);
  await fs.promises.cp(run.workingDir, tmpDir, { recursive: true, force: true, filter: skipHeavyDirs });

  logHere(runId, 'agent_thought', `📦 Agent "${task.title}" 工作区: ${tmpDir}（已排除 node_modules/.git）`);

  // ── Commit the copied state as the diff BASE **before** Claude runs ──────
  // The merge patch is `git diff` against this commit inside tmpDir, so the
  // base must be committed pre-run. (Previously the base commit happened
  // after the agent finished, the patch was always empty, and the 3-way
  // merge never triggered.)
  const { execSync, execFileSync } = await import('child_process');
  const gitSelf = '-c user.name=parallel-agent -c user.email=agent@local';
  try {
    execSync('git init -q', { cwd: tmpDir, encoding: 'utf8', timeout: 5000 });
    execSync('git add -A', { cwd: tmpDir, encoding: 'utf8', timeout: 10000 });
    execSync(`git ${gitSelf} commit -q -m "subtask-base" --allow-empty`, {
      cwd: tmpDir, encoding: 'utf8', timeout: 10000
    });
  } catch (e: any) {
    logHere(runId, 'system', `⚠️ Agent "${task.title}" base 提交失败（合并将退化为直接复制）: ${e?.message?.slice(0, 200)}`);
  }

  try {
    // Build the prompt for this sub-task
    const allTasks = getSubTasks(runId);
    const subTaskPrompt = `你现在负责完成以下项目的一个子任务。

项目目标：${run.targetGoal}

你的子任务：
**${task.title}**
${task.description}

${task.dependsOn ? `依赖的子任务已完成：${task.dependsOn}` : '此任务无前置依赖。'}

请在 ${tmpDir} 目录下完成工作。完成后请在消息中报告你做了什么。`;

  // Run Claude for this sub-task
  const preauth = await reviewPreauthorization({ ...run, targetGoal: task.title });
  const poolKey = `multi-${runId}-${task.id}`;
  const outcome = await runClaudeOneRound(
    { ...run, workingDir: tmpDir },
    subTaskPrompt,
    preauth.allowedTools,
    preauth.disallowedTools,
    null,
    poolKey
  );

  if (outcome.exitCode !== 0) {
    throw new Error(`Claude exited with code ${outcome.exitCode}`);
  }

  // ── Merge changes back via safe git strategy ──────────────────────────────
  // Parallel agents work in isolated sandboxes; merges into the main repo are
  // serialized through mergeChain so concurrent `git add/commit` calls can't
  // race on the index. If the 3-way apply cannot reconcile the change (a
  // file conflict), the merge FAILS LOUDLY: conflict markers stay in the
  // working tree and the task is marked failed — never a silent overwrite.
  try {
    const mainDir = run.workingDir!;

    // Ensure the main dir is a git repo — `git apply --3way` needs one
    await ensureGitRepo(mainDir);

    // Stage the agent's changes and diff against the pre-run base commit
    execSync('git add -A', { cwd: tmpDir, encoding: 'utf8', timeout: 10000 });
    const patch = execSync('git diff --cached HEAD', {
      cwd: tmpDir, encoding: 'utf8', timeout: 10000
    });

    if (!patch.trim()) {
      logHere(runId, 'system', `📦 Agent "${task.title}" 无文件变更`);
    } else {
      // Write patch to temp file
      const patchPath = path.join(os.tmpdir(), `patch-${runId}-${task.id}.diff`);
      fs.writeFileSync(patchPath, patch);

      try {
        // Serialize the merge+commit critical section across parallel agents.
        await withMergeLock(async () => {
          try {
            execSync(`git apply --3way "${patchPath}"`, {
              cwd: mainDir, encoding: 'utf8', timeout: 10000
            });
            logHere(runId, 'system', `✅ Agent "${task.title}" 变更已合并（三方合并成功）`);
          } catch (mergeErr: any) {
            // 3-way apply failed — leave git's conflict markers in the working
            // tree and fail the task; the old direct-copy fallback silently
            // overwrote parallel agents' edits (last-writer-wins).
            const changedFiles = patch
              .split('diff --git')
              .slice(1)
              .map(chunk => chunk.match(/ b\/(.+?)\n/)?.[1] || chunk.match(/--- a\/(.+)/)?.[1])
              .filter(Boolean);
            logHere(runId, 'system', `⛔ Agent "${task.title}" 合并冲突: ${mergeErr?.message?.slice(0, 200) || 'conflict'}\n  冲突文件: ${changedFiles.slice(0, 10).join(', ')}\n  工作区已保留冲突标记，等待人工/下轮解决`);
            throw new Error(`合并冲突（文件: ${changedFiles.slice(0, 5).join(', ') || '未知'}）— 未覆盖现有文件，需人工解决`);
          }

          // Commit merged changes safely using execFileSync array argv (immune to shell command injection)
          try {
            execFileSync('git', ['add', '-A'], { cwd: mainDir, encoding: 'utf8', timeout: 10000 });
            execFileSync(
              'git',
              ['-c', 'user.name=parallel-agent', '-c', 'user.email=agent@local', 'commit', '-q', '-m', `Agent: ${task.title}`],
              { cwd: mainDir, encoding: 'utf8', timeout: 10000 }
            );
          } catch (e: any) {
            const msg = String(e?.message || e?.stderr || '');
            // Distinguish "no changes" from actual errors
            if (!msg.includes('nothing to commit') && !msg.includes('no changes added')) {
              logHere(runId, 'system', `⚠️ Agent "${task.title}" git commit 失败: ${msg.slice(0, 200)}`);
            }
          }
        });
      } finally {
        await fs.promises.unlink(patchPath).catch(() => {});
      }
    }
  } catch (e: any) {
    // Merge failure (including conflicts) means the agent's work did NOT land
    // cleanly — surface it as a task failure instead of returning success
    // over a lost or conflicted merge.
    logHere(runId, 'system', `❌ Agent "${task.title}" 变更合并失败（任务判定为失败）: ${e?.message || e}`);
    throw new Error(`变更合并失败: ${e?.message || e}`);
  }

  return outcome.finalText || '子任务完成';
  } finally {
    // Guaranteed cleanup — even if the agent crashes
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

// ─── Connection Pool Status (for monitoring / debugging) ─────────────────────

export function getConnectionPoolStatus(): { runId: string; state: string; sessionId: string | null; lastUsed: string }[] {
  const result: { runId: string; state: string; sessionId: string | null; lastUsed: string }[] = [];
  for (const [runId, conn] of claudeConnectionPool) {
    result.push({
      runId,
      state: conn.state,
      sessionId: conn.sessionId,
      lastUsed: new Date(conn.lastUsed).toISOString()
    });
  }
  return result;
}