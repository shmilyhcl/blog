/**
 * Fleet Watchdog & Heartbeat (M5) — the external control loop from the
 * Super-agent design, personal edition:
 *
 *  - Watchdog tick (default 5min): scan `running` runs for LOG SILENCE
 *    (no new log entries beyond `watchdog_stall_minutes`). A stalled run is
 *    flagged (card summary) and the owner is notified ONCE per hour per run
 *    (通知纪律: same card, same anomaly, one push) — it never auto-kills;
 *    kill/resume stays a human decision (L2 升级阶梯).
 *  - Heartbeat tick (default 5min): probe every SSH node (updates
 *    status/last_error/heartbeat), optionally auto usage-sync when
 *    `usage_sync_auto`='1'.
 *
 * All timers are process-internal (started once from server.ts); every
 * action is best-effort — a watchdog failure must never take the app down.
 */
import { getRun, getLogs, listBoards, listCards, updateCardAgent, listAgentNodes, getSetting, setSetting, getCard, addFleetEvent } from '../db/sqlite';
import { probeAgentNode } from './agentFleetService';
import { notifyFeishu } from '../integrations/notify';

let watchdogTimer: NodeJS.Timeout | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;

/** runId → last stall notification time (通知纪律: ≤1/hour/run). */
const stallNotifiedAt = new Map<string, number>();
const STALL_RENOTIFY_MS = 60 * 60 * 1000;

function staleSinceMinutes(runId: string): number | null {
  try {
    const logs = getLogs(runId);
    const last = logs.length > 0 ? logs[logs.length - 1] : null;
    const lastTs = last?.timestamp ? Date.parse(last.timestamp) : NaN;
    const anchor = Number.isNaN(lastTs) ? Date.parse(getRun(runId)?.createdAt || '') || Date.now() : lastTs;
    return (Date.now() - anchor) / 60000;
  } catch {
    return null;
  }
}

/** One watchdog sweep: flag + notify stalled runs. Never throws. */
export async function watchdogSweep(): Promise<{ stalled: string[] }> {
  const threshold = Math.max(5, Number(getSetting('watchdog_stall_minutes', '15')) || 15);
  const stalled: string[] = [];
  try {
    for (const board of listBoards()) {
      for (const card of listCards(board.id)) {
        if (card.agent_status !== 'running' || !card.agent_run_id) continue;
        const run = getRun(card.agent_run_id);
        if (!run || run.status !== 'running') continue;
        const silentMin = staleSinceMinutes(run.id);
        if (silentMin === null || silentMin < threshold) continue;

        stalled.push(run.id);
        addFleetEvent('watchdog_stall', `疑似停滞：${card.title}`, `${Math.round(silentMin)} 分钟无日志增长（阈值 ${threshold} 分钟）`, card.id, board.id);
        const lastNotified = stallNotifiedAt.get(run.id) || 0;
        const dueForNotify = Date.now() - lastNotified > STALL_RENOTIFY_MS;
        updateCardAgent(card.id, {
          agent_summary: `🚨 Watchdog：run 已 ${Math.round(silentMin)} 分钟无日志增长（阈值 ${threshold}min），疑似停滞——可在控制台查看/终止后重新派发`,
        });
        if (dueForNotify) {
          stallNotifiedAt.set(run.id, Date.now());
          void notifyFeishu(`🚨 Watchdog 疑似停滞：${card.title}`, [
            `**卡片:** ${card.title}`,
            `**Run:** ${run.id}`,
            `**停滞:** ${Math.round(silentMin)} 分钟无日志增长（阈值 ${threshold} 分钟）`,
            '已标记未终止——请在控制台查看日志后决定终止或等待。',
          ], { success: false });
        }
      }
    }
  } catch { /* never take the app down */ }

  // K0 定时触发：到点自动跑一轮启动流水（主动性的最后一块拼图）。
  try {
    if (getSetting('kickoff_auto_enabled', '') === '1') {
      const timeCfg = getSetting('kickoff_auto_time', '09:00');
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const today = now.toISOString().slice(0, 10);
      const alreadyToday = getSetting('kickoff_last_run_date', '') === today;
      if (hhmm >= timeCfg && !alreadyToday) {
        const boardIds = getSetting('kickoff_auto_boards', '').split(',').map(s => s.trim()).filter(Boolean);
        if (boardIds.length > 0) {
          // Mark first, run async — a slow kickoff must not re-trigger every tick.
          setSetting('kickoff_last_run_date', today);
          void (async () => {
            try {
              const { runProjectKickoff } = await import('./projectKickoffService');
              addFleetEvent('kickoff_auto', `定时启动流水触发（${boardIds.length} 个项目）`, `配置时间 ${timeCfg}`);
              for (const bid of boardIds.slice(0, 5)) {
                try { await runProjectKickoff(bid); } catch { /* per-board best effort */ }
              }
            } catch { /* best effort */ }
          })();
        }
      }
    }
  } catch { /* best effort */ }
  return { stalled };
}

/** One heartbeat sweep: probe SSH nodes (status/heartbeat freshness). */
export async function heartbeatSweep(): Promise<{ probed: number; online: number }> {
  let probed = 0;
  let online = 0;
  try {
    const nodes = listAgentNodes().filter(n => n.transport === 'ssh' && n.status !== 'disabled');
    for (const node of nodes) {
      const r = probeAgentNode(node.id);
      probed++;
      if (r.ok) online++;
      // Optional real-quota backflow (E-metric truth) when enabled.
      if (getSetting('usage_sync_auto', '') === '1') {
        try {
          const { syncNodeUsage } = await import('./usageSyncService');
          void syncNodeUsage(node.id).catch(() => { /* best effort */ });
        } catch { /* best effort */ }
      }
    }
  } catch { /* best effort */ }
  return { probed, online };
}

export function startFleetTimers(): void {
  if (watchdogTimer || heartbeatTimer) return;
  const wdSec = Math.max(60, Number(getSetting('watchdog_interval_sec', '300')) || 300);
  const hbSec = Math.max(60, Number(getSetting('heartbeat_interval_sec', '300')) || 300);
  watchdogTimer = setInterval(() => { void watchdogSweep(); }, wdSec * 1000);
  watchdogTimer.unref?.();
  heartbeatTimer = setInterval(() => { void heartbeatSweep(); }, hbSec * 1000);
  heartbeatTimer.unref?.();
  console.log(`[watchdog] fleet timers started: watchdog ${wdSec}s, heartbeat ${hbSec}s (ssh probes)`);
}

export function stopFleetTimers(): void {
  if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

/** Test helper: expose sweep internals without leaking timers. */
export function _getCardForRun(runId: string) {
  const run = getRun(runId);
  return run ? getCard((run as any).card_id || '') : undefined;
}
