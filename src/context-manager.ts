/**
 * Context compression for simulated mode — canonical pure module.
 *
 * Keep recent logs in full, compress older ones to save tokens.
 * Without compression, a 50-round run can accumulate 10k+ lines of history.
 *
 * The DB-touching companions (compactHistoryForRun, llmSummarizeContext)
 * stay in agentRunner.ts; they invalidate the shared cache here via
 * invalidateCompressCache(runId) after deleting logs.
 */

import { AgentLog } from './types';

export const CONTEXT_FULL_WINDOW = 15;        // Keep last N logs in full
export const CONTEXT_COMPRESS_BEFORE = 8;     // When total > this, compress old logs
const CONTEXT_MAX_TOTAL_CHARS = 12000;        // Hard cap on history length

// Cache: runId → { logCount, compressedResult }
// Avoids O(n) recompression when the log count hasn't changed.
const _compressCache = new Map<string, { logCount: number; result: string }>();

/** Drop the cached compression for a run — call after mutating its logs. */
export function invalidateCompressCache(runId: string): void {
  _compressCache.delete(runId);
}

export function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '...';
}

/**
 * Compress old log entries into a summary, keeping recent entries intact.
 * Returns a formatted history string optimized for LLM context.
 * Caches the result per run — invalidates when new logs are added.
 */
export function compressHistory(logs: AgentLog[], runId?: string): string {
  // Cache check: if log count hasn't changed, return cached result
  if (runId) {
    const cached = _compressCache.get(runId);
    if (cached && cached.logCount === logs.length) {
      return cached.result;
    }
  }

  if (logs.length <= CONTEXT_COMPRESS_BEFORE) {
    // No compression needed
    const result = logs.map(l => `[${l.timestamp}] [${l.sender.toUpperCase()}]: ${l.message}`).join('\n');
    if (runId) _compressCache.set(runId, { logCount: logs.length, result });
    return result;
  }

  // ─── Smart Compression (Claude Code inspired) ─────────────────────────────
  // Priority tiers for what to preserve:
  //   Tier 1 (never compress):  agent_to_claude prompts, user goals, approvals
  //   Tier 2 (light compress):  agent_thought decisions, safety reviews
  //   Tier 3 (heavy compress):  tool results, claude text, system messages

  const recent = logs.slice(-CONTEXT_FULL_WINDOW);
  const old = logs.slice(0, logs.length - CONTEXT_FULL_WINDOW);

  // Separate old logs by priority
  const tier1: AgentLog[] = []; // Critical: keep full
  const tier2: AgentLog[] = []; // Important: summarize
  const tier3: AgentLog[] = []; // Details: compress heavily

  for (const l of old) {
    switch (l.sender) {
      case 'agent_to_claude':
      case 'agent_auth':
        tier1.push(l); // Never lose prompts and decisions
        break;
      case 'agent_thought':
        tier2.push(l); // Summarize reasoning
        break;
      case 'result':
      case 'claude_text':
      case 'claude_tool_result':
      case 'claude_tool_use':
      case 'system':
      default:
        tier3.push(l); // Compress to stats
    }
  }

  const parts: string[] = [];

  // Tier 1: Full preservation (critical context)
  if (tier1.length > 0) {
    parts.push(`[--- Critical Context (${tier1.length} entries, preserved in full) ---]`);
    for (const l of tier1.slice(-8)) { // Cap at last 8 critical entries
      parts.push(`[${l.sender.toUpperCase()}]: ${truncate(l.message, 600)}`);
    }
    if (tier1.length > 8) {
      parts.push(`... and ${tier1.length - 8} more critical entries (preserved above)`);
    }
  }

  // Tier 2: Summarized reasoning
  if (tier2.length > 0) {
    const keyDecisions = tier2
      .filter(l => /finished|completed|approved|rejected|failed/i.test(l.message))
      .slice(-5); // Keep only decision points
    if (keyDecisions.length > 0) {
      parts.push(`[--- Key Decisions (${keyDecisions.length}/${tier2.length} preserved) ---]`);
      for (const l of keyDecisions) {
        parts.push(`[${l.sender.toUpperCase()}]: ${truncate(l.message, 300)}`);
      }
    }
  }

  // Tier 3: Statistical summary (like Claude's auto-truncate)
  if (tier3.length > 0) {
    const toolCalls = tier3.filter(l => l.sender === 'result' || l.sender === 'claude_tool_use').length;
    const claudeText = tier3.filter(l => l.sender === 'claude_text').length;
    const errors = tier3.filter(l => l.sender === 'system' && !l.isSafe).length;
    const filesWritten = tier3.filter(l =>
      l.sender === 'result' && /write_file|copied|created/i.test(l.message)
    ).length;

    parts.push(`[--- Early History (${tier3.length} entries, compressed) ---]`);
    parts.push(`  ${toolCalls} tool calls, ${claudeText} messages, ${filesWritten} files written, ${errors} errors`);

    // Keep the last tool result for continuity
    const lastTool = [...tier3].reverse().find(l => l.sender === 'result');
    if (lastTool) {
      parts.push(`  Last action: ${truncate(lastTool.message, 150)}`);
    }
  }

  // Recent history: preserve the latest 2 tool results generously (up to 4500 chars)
  // so simulated-mode agents don't get stuck retrying read_file in an infinite truncation loop.
  parts.push('\n--- Recent History ---');
  const recentResultIndices = new Set<number>();
  for (let i = recent.length - 1; i >= 0 && recentResultIndices.size < 2; i--) {
    if (recent[i].sender === 'result') recentResultIndices.add(i);
  }
  const formatToolTruncated = (msg: string, maxLen: number): string => {
    if (msg.length <= maxLen) return msg;
    return `${msg.slice(0, maxLen)}\n[... output truncated at ${maxLen}/${msg.length} chars; do NOT re-read the whole file — use sed -n 'start,endp' to inspect remaining lines]`;
  };
  const recentFormatted = recent.map((l, idx) => {
    const limit = recentResultIndices.has(idx) ? 4500 : 800;
    const body = recentResultIndices.has(idx) ? formatToolTruncated(l.message, limit) : truncate(l.message, limit);
    return `[${l.timestamp}] [${l.sender.toUpperCase()}]: ${body}`;
  }).join('\n');
  parts.push(recentFormatted);

  // Final length check
  let combined = parts.join('\n');
  if (combined.length > CONTEXT_MAX_TOTAL_CHARS) {
    // Preserve critical tier1 + last 3 recent entries with generous budget for the newest tool result
    const t1Block = tier1.slice(-5).map(l => `[${l.sender.toUpperCase()}]: ${truncate(l.message, 400)}`).join('\n');
    const tail = recent.slice(-3);
    const tailFormatted = tail.map((l, idx) => {
      const isNewest = idx === tail.length - 1;
      const limit = isNewest ? 4800 : 700;
      const body = isNewest && l.sender === 'result' ? formatToolTruncated(l.message, limit) : truncate(l.message, limit);
      return `[${l.sender.toUpperCase()}]: ${body}`;
    }).join('\n');
    combined = (t1Block ? `${t1Block}\n\n` : '') + `--- Recent (trimmed) ---\n${tailFormatted}`;
    if (combined.length > CONTEXT_MAX_TOTAL_CHARS) {
      combined = combined.slice(0, CONTEXT_MAX_TOTAL_CHARS - 3) + '...';
    }
  }

  if (runId) _compressCache.set(runId, { logCount: logs.length, result: combined });
  return combined;
}
