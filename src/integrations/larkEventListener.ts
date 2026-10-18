/**
 * Feishu / Lark Task Event Listener Service
 *
 * Spawns and supervises `lark-cli event consume task.task.update_user_access_v2`
 * to listen for real-time task creation, updates, and completions in Feishu,
 * broadcasting events via SSE and triggering automatic board synchronization.
 */

import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { pollDueSources } from './taskSources';

export interface LarkTaskEvent {
  event_id: string;
  task_guid: string;
  event_types: string[];
  timestamp?: string;
}

export interface LarkListenerStatus {
  running: boolean;
  ready: boolean;
  pid: number | null;
  lastEvent: LarkTaskEvent | null;
  lastEventAt: string | null;
  eventCount: number;
  error: string | null;
  hint: string | null;
  startedAt: string | null;
}

export const larkEventEmitter = new EventEmitter();

let childProcess: ChildProcess | null = null;
let isReady = false;
let lastEvent: LarkTaskEvent | null = null;
let lastEventAt: string | null = null;
let eventCount = 0;
let lastError: string | null = null;
let lastHint: string | null = null;
let startedAt: string | null = null;

const seenEventIds = new Set<string>();
const MAX_SEEN_EVENTS = 500;

let syncDebounceTimer: NodeJS.Timeout | null = null;

function triggerAutoSync(event: LarkTaskEvent) {
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(async () => {
    try {
      await pollDueSources();
      larkEventEmitter.emit('board_synced', { triggerEvent: event, time: new Date().toISOString() });
    } catch (e: any) {
      console.warn('[lark-listener] auto-sync after event failed:', e?.message || e);
    }
  }, 1000);
}

export function getLarkEventListenerStatus(): LarkListenerStatus {
  return {
    running: childProcess !== null && !childProcess.killed,
    ready: isReady,
    pid: childProcess?.pid || null,
    lastEvent,
    lastEventAt,
    eventCount,
    error: lastError,
    hint: lastHint,
    startedAt,
  };
}

export function startLarkEventListener(identity: 'auto' | 'bot' | 'user' = 'auto'): {
  started: boolean;
  message: string;
} {
  if (childProcess && !childProcess.killed) {
    return { started: true, message: '飞书事件监听服务已在运行中' };
  }

  isReady = false;
  lastError = null;
  lastHint = null;
  startedAt = new Date().toISOString();

  const pathEnv = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`;
  const args = [
    'event',
    'consume',
    'task.task.update_user_access_v2',
    '--as',
    identity,
    '--jq',
    '{event_id: .header.event_id, task_guid: .event.task_guid, event_types: .event.event_types, timestamp: .header.create_time}',
  ];

  try {
    childProcess = spawn('lark-cli', args, {
      env: { ...process.env, PATH: pathEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    childProcess.stdout?.setEncoding('utf8');
    childProcess.stderr?.setEncoding('utf8');

    let stdoutBuffer = '';

    childProcess.stdout?.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as LarkTaskEvent;
          if (parsed && parsed.task_guid) {
            if (parsed.event_id && seenEventIds.has(parsed.event_id)) {
              continue;
            }
            if (parsed.event_id) {
              seenEventIds.add(parsed.event_id);
              if (seenEventIds.size > MAX_SEEN_EVENTS) {
                const first = seenEventIds.values().next().value;
                if (first) seenEventIds.delete(first);
              }
            }

            eventCount++;
            lastEvent = parsed;
            lastEventAt = new Date().toISOString();

            larkEventEmitter.emit('task_event', parsed);
            triggerAutoSync(parsed);
          }
        } catch {
          // Non-JSON line or output fragment
        }
      }
    });

    childProcess.stderr?.on('data', (chunk: string) => {
      const text = chunk.toString();
      if (text.includes('[event] ready')) {
        isReady = true;
        lastError = null;
      }

      // Check for structured JSON error envelopes
      const jsonMatch = text.match(/\{[\s\S]*"ok"\s*:\s*false[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const errEnvelope = JSON.parse(jsonMatch[0]);
          if (errEnvelope?.error) {
            lastError = errEnvelope.error.message || '未知错误';
            if (errEnvelope.error.hint) {
              lastHint = errEnvelope.error.hint;
            }
          }
        } catch { /* ignore parse error */ }
      }
    });

    childProcess.on('exit', (code, signal) => {
      isReady = false;
      const currentPid = childProcess?.pid;
      childProcess = null;
      if (code !== 0 && signal !== 'SIGTERM') {
        const exitMsg = `进程已退出 (code: ${code}, signal: ${signal || 'none'})`;
        if (!lastError) lastError = exitMsg;
        console.warn(`[lark-listener] pid ${currentPid} exited: ${exitMsg}`);
      }
    });

    childProcess.on('error', (err) => {
      isReady = false;
      lastError = `启动 lark-cli 失败: ${err.message}`;
      childProcess = null;
    });

    return { started: true, message: '飞书事件监听进程已启动' };
  } catch (err: any) {
    lastError = err?.message || String(err);
    return { started: false, message: `启动失败: ${lastError}` };
  }
}

export function stopLarkEventListener(): { stopped: boolean; message: string } {
  if (!childProcess || childProcess.killed) {
    childProcess = null;
    isReady = false;
    return { stopped: true, message: '监听服务未运行' };
  }

  try {
    // Close stdin gracefully per lark-event skill contract
    childProcess.stdin?.end();
    childProcess.kill('SIGTERM');
    childProcess = null;
    isReady = false;
    return { stopped: true, message: '已停止飞书事件监听服务' };
  } catch (e: any) {
    return { stopped: false, message: `停止失败: ${e?.message || e}` };
  }
}
