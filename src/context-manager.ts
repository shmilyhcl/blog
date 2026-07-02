import { AgentRun } from './types';

// ─── Context Compression for Simulated Mode ─────────────────────────────────
const CONTEXT_FULL_WINDOW = 15;
const CONTEXT_COMPRESS_BEFORE = 8;
const CONTEXT_MAX_TOTAL_CHARS = 12000;

// Cache: runId → { logCount, compressedResult }
const _compressCache = new Map<string, { logCount: number; result: string }>();

interface AgentLog {
  id: string; runId: string; sender: string; message: string;
  isSafe: boolean; requiresApproval: boolean; isApproved: boolean; timestamp: string;
}

function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '...';
}

function compressOldLogs(oldLogs: AgentLog[]): string {
  if (oldLogs.length === 0) return '';
  const toolCalls = oldLogs.filter(l => l.sender === 'result').length;
  const thoughts = oldLogs.filter(l => l.sender === 'agent_thought').length;
  const claudeMsgs = oldLogs.filter(l => l.sender === 'claude').length;
  const errors = oldLogs.filter(l => l.sender === 'system' && !l.isSafe).length;
  const lastTool = [...oldLogs].reverse().find(l => l.sender === 'result');
  return `[Early history summary: ${oldLogs.length} entries | ${thoughts} thoughts, ${claudeMsgs} messages, ${toolCalls} tool calls, ${errors} errors]` +
    (lastTool ? `\nLast completed action: ${lastTool.message.slice(0, 120)}` : '');
}

/**
 * Compress old log entries into a summary, keeping recent entries intact.
 * Caches the result per run — invalidates when new logs are added.
 */
export function compressHistory(logs: AgentLog[], runId?: string): string {
  if (runId) {
    const cached = _compressCache.get(runId);
    if (cached && cached.logCount === logs.length) return cached.result;
  }

  if (logs.length <= CONTEXT_COMPRESS_BEFORE) {
    const result = logs.map(l => `[${l.timestamp}] [${l.sender.toUpperCase()}]: ${l.message}`).join('\n');
    if (runId) _compressCache.set(runId, { logCount: logs.length, result });
    return result;
  }

  // Priority tiers
  const recent = logs.slice(-CONTEXT_FULL_WINDOW);
  const old = logs.slice(0, logs.length - CONTEXT_FULL_WINDOW);

  const tier1: AgentLog[] = [], tier2: AgentLog[] = [], tier3: AgentLog[] = [];
  for (const l of old) {
    switch (l.sender) {
      case 'agent_to_claude': case 'agent_auth': tier1.push(l); break;
      case 'agent_thought': tier2.push(l); break;
      default: tier3.push(l);
    }
  }

  const parts: string[] = [];
  if (tier1.length > 0) {
    parts.push(`[--- Critical Context (${tier1.length} entries, preserved in full) ---]`);
    for (const l of tier1.slice(-8)) parts.push(`[${l.sender.toUpperCase()}]: ${truncate(l.message, 600)}`);
  }
  if (tier2.length > 0) {
    const keyDecisions = tier2.filter(l => /finished|completed|approved|rejected|failed/i.test(l.message)).slice(-5);
    if (keyDecisions.length > 0) {
      parts.push(`[--- Key Decisions (${keyDecisions.length}/${tier2.length} preserved) ---]`);
      for (const l of keyDecisions) parts.push(`[${l.sender.toUpperCase()}]: ${truncate(l.message, 300)}`);
    }
  }
  if (tier3.length > 0) {
    const toolCalls = tier3.filter(l => l.sender === 'result' || l.sender === 'claude_tool_use').length;
    const filesWritten = tier3.filter(l => l.sender === 'result' && /write_file|copied|created/i.test(l.message)).length;
    parts.push(`[--- Early History (${tier3.length} entries, compressed) ---]`);
    parts.push(`  ${toolCalls} tool calls, ${filesWritten} files written`);
    const lastTool = [...tier3].reverse().find(l => l.sender === 'result');
    if (lastTool) parts.push(`  Last action: ${truncate(lastTool.message, 150)}`);
  }

  parts.push('\n--- Recent History ---');
  parts.push(recent.map(l => `[${l.timestamp}] [${l.sender.toUpperCase()}]: ${truncate(l.message, 800)}`).join('\n'));

  let combined = parts.join('\n');
  if (combined.length > CONTEXT_MAX_TOTAL_CHARS) {
    combined = tier1.slice(-5).map(l => `[${l.sender.toUpperCase()}]: ${truncate(l.message, 400)}`).join('\n')
      + '\n\n--- Recent (truncated) ---\n'
      + recent.slice(-3).map(l => `[${l.sender.toUpperCase()}]: ${truncate(l.message, 300)}`).join('\n');
  }

  if (runId) _compressCache.set(runId, { logCount: logs.length, result: combined });
  return combined;
}

/**
 * Compact a run's history by keeping only the most recent N logs.
 */
export function compactHistoryForRun(runId: string, keepLast: number = CONTEXT_FULL_WINDOW): void {
  const { getLogs, createLog, db } = require('../db/sqlite');
  const logs = getLogs(runId);
  if (logs.length <= keepLast) return;

  const sorted = [...logs].sort((a: AgentLog, b: AgentLog) => a.timestamp.localeCompare(b.timestamp));
  const cutoffTs = sorted[sorted.length - keepLast]?.timestamp;
  if (!cutoffTs) return;

  try {
    db.prepare('DELETE FROM logs WHERE runId = ? AND timestamp < ?').run(runId, cutoffTs);
  } catch (e: any) {
    console.warn(`[compactHistoryForRun] Failed to delete old logs: ${e?.message}`);
  }

  _compressCache.delete(runId);
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId, sender: 'system',
    message: `🗜️ 上下文已压缩：保留最近 ${keepLast} 条日志，删除 ${sorted.length - keepLast} 条旧日志`,
    isSafe: true, requiresApproval: false, isApproved: true,
    timestamp: new Date().toISOString()
  });
}
