/**
 * Multi-Agent Real Quota & Usage Sync Service.
 *
 * Reads actual daily token / cost / rate-limit telemetry per executor:
 *  - claude (local)    → Direct fast scan of ~/.claude/projects/**\/*.jsonl (+ ccusage fallback)
 *  - claude (SSH)      → Remote `ccusage daily --json` (+ fleet runs fallback)
 *  - codearts (local)  → Read-only SQLite query on ~/.codeartsdoer/cli-data/opencode.db
 *  - codex (local)     → Direct parse of ~/.codex/sessions/YYYY/MM/DD/*.jsonl (tokens + real rate_limits %)
 *  - others / fallback → Orchestrator `runs` ledger for today on that node_id
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';
import { getAgentNode, updateAgentNode, listAgentNodes, getSetting, setSetting, initDb } from '../db/sqlite';

const PATH_PREFIX = 'export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/bin:$HOME/.cargo/bin";';
const USAGE_CMD = `${PATH_PREFIX} if command -v ccusage >/dev/null 2>&1; then ccusage daily --json; else npx -y ccusage@latest daily --json; fi`;

export interface LiveQuotaTelemetry {
  source: string;
  tokens: number;
  costUsd: number;
  model?: string | null;
  rateLimitPercent?: number | null;
  rateLimitWindow?: string | null;
  rateLimitResetAt?: string | null;
  syncedAt: string;
  note?: string | null;
}

export interface UsageSyncResult {
  ok: boolean;
  source?: string;
  tokens?: number;
  costUsd?: number;
  model?: string | null;
  rateLimitPercent?: number | null;
  rateLimitResetAt?: string | null;
  note?: string | null;
  output?: string;
  error?: string;
}

function getLocalTodayStr(): string {
  return new Date().toLocaleDateString('sv'); // YYYY-MM-DD in local timezone
}

function getLocalTodayStartMs(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function getNodeLiveQuota(nodeId: string): LiveQuotaTelemetry | null {
  try {
    const raw = getSetting(`node_live_quota_${nodeId}`, '');
    if (!raw) return null;
    return JSON.parse(raw) as LiveQuotaTelemetry;
  } catch {
    return null;
  }
}

function saveNodeLiveQuota(nodeId: string, telemetry: LiveQuotaTelemetry): void {
  try {
    setSetting(`node_live_quota_${nodeId}`, JSON.stringify(telemetry));
  } catch { /* best effort */ }
}

function runRemote(cmd: string, host: string, port: number, sshOptions?: string | null, timeoutMs = 45_000): Promise<{ exitCode: number | null; output: string; stderr?: string }> {
  return new Promise((resolve) => {
    const argv = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new', '-p', String(port)];
    if (sshOptions?.trim()) argv.push(...sshOptions.trim().split(/\s+/));
    argv.push(host, cmd);
    let child;
    try {
      child = spawn('ssh', argv, { cwd: process.cwd(), env: { ...process.env, FORCE_COLOR: '0', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      resolve({ exitCode: -1, output: `spawn 失败: ${e?.message || e}` });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (code: number | null) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode: code, output: stdout.trim().slice(-200_000), stderr: stderr.trim().slice(-2000) });
      }
    };
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* dead */ } finish(-1); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', (err) => { stderr += `\n${err.message}`; finish(-1); });
    child.on('exit', (code) => finish(code));
  });
}

function extractFirstJsonValue(text: string): string | null {
  const m = /[{[]/.exec(text);
  if (!m) return null;
  const start = m.index;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Parse ccusage `daily --json` output → today's {tokens, costUsd}. */
export function parseCcusageDaily(jsonText: string): { tokens: number; costUsd: number } | null {
  try {
    const payload = extractFirstJsonValue(jsonText);
    if (!payload) return null;
    const parsed = JSON.parse(payload);
    const items: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.daily) ? parsed.daily : [];
    const dated = items.filter(i => i && typeof i.period === 'string' && /^\d{4}-\d{2}-\d{2}/.test(i.period));
    if (dated.length === 0) return null;
    const today = getLocalTodayStr();
    const dayRows = dated.filter(i => i.period.startsWith(today));
    const pick = dayRows.find(i => i.agent === 'all') || dayRows[0] || dated[dated.length - 1];
    const tokens = Number(pick?.dailyTokens ?? pick?.totalTokens ?? 0);
    const costUsd = Number(pick?.dailyCost ?? pick?.totalCost ?? 0);
    if (!Number.isFinite(tokens) || tokens <= 0) return null;
    return { tokens, costUsd: Number.isFinite(costUsd) ? costUsd : 0 };
  } catch {
    return null;
  }
}

/**
 * Direct fast scan of local Claude Code JSONL logs (~/.claude/projects/**\/*.jsonl)
 * for today's local date. Zero external CLI dependency, finishes in ~10-30ms.
 */
export function readLocalClaudeDailyUsage(claudeDir?: string): { tokens: number; costUsd: number; model: string | null; filesScanned: number } {
  const root = path.join(claudeDir || path.join(os.homedir(), '.claude'), 'projects');
  if (!fs.existsSync(root)) return { tokens: 0, costUsd: 0, model: null, filesScanned: 0 };

  const todayStartMs = getLocalTodayStartMs();
  // Deduplicate streaming assistant snapshots by message.id (keep max output_tokens per message)
  const msgUsage = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>();
  let anonymousTokens = 0;
  let latestModel: string | null = null;
  let filesScanned = 0;

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs < todayStartMs) continue; // skip older files
          filesScanned++;
          const lines = fs.readFileSync(full, 'utf8').split('\n');
          for (const line of lines) {
            if (!line || !line.includes('"usage"')) continue;
            let obj: any;
            try { obj = JSON.parse(line); } catch { continue; }
            const ts = obj?.timestamp ? Date.parse(obj.timestamp) : NaN;
            if (Number.isFinite(ts) && ts < todayStartMs) continue;
            const u = obj?.message?.usage || obj?.usage;
            if (!u || typeof u !== 'object') continue;
            const input = Number(u.input_tokens || 0);
            const output = Number(u.output_tokens || 0);
            const cacheRead = Number(u.cache_read_input_tokens || 0);
            const cacheWrite = Number(u.cache_creation_input_tokens || 0);
            if (obj?.message?.model) latestModel = String(obj.message.model);
            const msgId = obj?.message?.id || obj?.requestId;
            if (msgId) {
              const prev = msgUsage.get(msgId);
              if (!prev || output >= prev.output) {
                msgUsage.set(msgId, { input, output, cacheRead, cacheWrite });
              }
            } else {
              anonymousTokens += input + output + cacheRead + cacheWrite;
            }
          }
        } catch { /* ignore unreadable file */ }
      }
    }
  };
  walk(root);

  let totalTokens = anonymousTokens;
  let estCost = 0;
  for (const u of msgUsage.values()) {
    totalTokens += u.input + u.output + u.cacheRead + u.cacheWrite;
    // Conservative blended estimate ($3/M input, $15/M output, $0.3/M cacheRead, $3.75/M cacheWrite)
    estCost += (u.input * 3 + u.output * 15 + u.cacheRead * 0.3 + u.cacheWrite * 3.75) / 1_000_000;
  }
  return {
    tokens: Math.round(totalTokens),
    costUsd: Number(estCost.toFixed(4)),
    model: latestModel,
    filesScanned,
  };
}

/**
 * Read today's CodeArts CLI consumption directly from ~/.codeartsdoer/cli-data/opencode.db (read-only).
 */
export function readLocalCodeArtsDailyUsage(): { tokens: number; costUsd: number; model: string | null; messages: number } | null {
  const dbPath = path.join(os.homedir(), '.codeartsdoer', 'cli-data', 'opencode.db');
  if (!fs.existsSync(dbPath)) return null;
  let roDb: Database.Database | null = null;
  try {
    roDb = new Database(dbPath, { readonly: true });
    const todayStartMs = getLocalTodayStartMs();
    const rows = roDb.prepare('SELECT time_created, data FROM message WHERE time_created >= ? ORDER BY time_created ASC').all(todayStartMs) as Array<{ time_created: number; data: string }>;
    let tokens = 0;
    let costUsd = 0;
    let model: string | null = null;
    let messages = 0;
    for (const r of rows) {
      try {
        const d = JSON.parse(r.data);
        if (d.role !== 'assistant' || !d.tokens) continue;
        messages++;
        const t = Number(d.tokens.total || 0) || (
          Number(d.tokens.input || 0) +
          Number(d.tokens.output || 0) +
          Number(d.tokens.reasoning || 0) +
          Number(d.tokens.cache?.read || 0) +
          Number(d.tokens.cache?.write || 0)
        );
        tokens += t;
        if (Number.isFinite(Number(d.cost))) costUsd += Number(d.cost);
        if (d.modelID) model = String(d.modelID);
      } catch { /* ignore malformed row */ }
    }
    return { tokens: Math.round(tokens), costUsd: Number(costUsd.toFixed(4)), model, messages };
  } catch {
    return null;
  } finally {
    try { roDb?.close(); } catch { /* ignore */ }
  }
}

/**
 * Read today's Codex CLI consumption & real rate_limits from ~/.codex/sessions/YYYY/MM/DD/*.jsonl.
 */
export function readLocalCodexDailyUsage(): {
  tokens: number;
  rateLimitPercent: number | null;
  rateLimitWindow: string | null;
  rateLimitResetAt: string | null;
  sessions: number;
} | null {
  const [yyyy, mm, dd] = getLocalTodayStr().split('-');
  const dayDir = path.join(os.homedir(), '.codex', 'sessions', yyyy, mm, dd);
  if (!fs.existsSync(dayDir)) return { tokens: 0, rateLimitPercent: null, rateLimitWindow: null, rateLimitResetAt: null, sessions: 0 };

  let files: string[];
  try { files = fs.readdirSync(dayDir).filter(f => f.endsWith('.jsonl')).sort(); } catch { return null; }

  let totalTokens = 0;
  let latestPct: number | null = null;
  let latestWindow: string | null = null;
  let latestResetAt: string | null = null;

  for (const f of files) {
    try {
      const lines = fs.readFileSync(path.join(dayDir, f), 'utf8').split('\n').filter(Boolean);
      let sessionMaxTokens = 0;
      for (const l of lines) {
        if (!l.includes('token_count')) continue;
        try {
          const obj = JSON.parse(l);
          const p = obj?.payload;
          if (p?.type !== 'token_count') continue;
          const t = Number(p?.info?.total_token_usage?.total_tokens || 0);
          if (t > sessionMaxTokens) sessionMaxTokens = t;
          const primary = p?.rate_limits?.primary;
          if (primary && typeof primary.used_percent === 'number') {
            latestPct = Math.round(primary.used_percent * 10) / 10;
            if (primary.window_minutes) {
              latestWindow = primary.window_minutes >= 60 ? `${Math.round(primary.window_minutes / 60)}h 窗口` : `${primary.window_minutes}m 窗口`;
            }
            if (primary.resets_at) {
              const ms = Number(primary.resets_at) > 1e12 ? Number(primary.resets_at) : Number(primary.resets_at) * 1000;
              if (Number.isFinite(ms)) latestResetAt = new Date(ms).toISOString();
            }
          }
        } catch { /* ignore */ }
      }
      totalTokens += sessionMaxTokens;
    } catch { /* ignore */ }
  }

  return {
    tokens: Math.round(totalTokens),
    rateLimitPercent: latestPct,
    rateLimitWindow: latestWindow,
    rateLimitResetAt: latestResetAt,
    sessions: files.length,
  };
}

/**
 * Fallback: aggregate today's runs & tokens directly from our orchestrator SQLite `runs` table.
 */
function readFleetRunsDailyUsage(nodeId: string): { runs: number; tokens: number; costUsd: number } {
  try {
    const db = initDb();
    const todayIso = new Date(getLocalTodayStartMs()).toISOString();
    const row = db.prepare(`
      SELECT COUNT(*) as cnt, COALESCE(SUM(currentTokens), 0) as tok
      FROM runs
      WHERE node_id = ? AND createdAt >= ?
    `).get(nodeId, todayIso) as { cnt: number; tok: number } | undefined;
    const tokens = Number(row?.tok || 0);
    const costUsd = Number((tokens * 0.000003).toFixed(4));
    return { runs: Number(row?.cnt || 0), tokens, costUsd };
  } catch {
    return { runs: 0, tokens: 0, costUsd: 0 };
  }
}

/** Sync one node's real usage using the best ledger for its executor & transport. */
export async function syncNodeUsage(nodeId: string): Promise<UsageSyncResult> {
  const node = getAgentNode(nodeId);
  if (!node) return { ok: false, error: '节点不存在' };

  const ex = (node.executor || '').toLowerCase();
  const nowIso = new Date().toISOString();
  let tokens = 0;
  let costUsd = 0;
  let source = '编排器本地记录';
  let model: string | null = null;
  let rateLimitPercent: number | null = null;
  let rateLimitWindow: string | null = null;
  let rateLimitResetAt: string | null = null;
  let note: string | null = null;

  if (node.transport === 'ssh') {
    if (!node.host) return { ok: false, error: 'SSH 节点未配置 host' };
    const result = await runRemote(USAGE_CMD, node.host, node.ssh_port || 22, node.ssh_options);
    const parsed = result.exitCode === 0 ? parseCcusageDaily(result.output) : null;
    if (parsed) {
      tokens = parsed.tokens;
      costUsd = parsed.costUsd;
      source = `远程 ccusage (${node.host})`;
    } else {
      const fallback = readFleetRunsDailyUsage(nodeId);
      tokens = Math.max(fallback.tokens, node.used_tokens_today || 0);
      costUsd = Math.max(fallback.costUsd, node.used_cost_usd_today || 0);
      source = '编排器本地记录（远程 ccusage 不可用）';
      note = result.exitCode !== 0 ? `远程 ccusage 返回 exit ${result.exitCode}，已回退编排器统计` : '今日暂无远端 ccusage 账单记录';
    }
  } else if (ex === 'claude') {
    // Support custom CLAUDE_CONFIG_DIR in command_override
    const dirMatch = node.command_override?.match(/CLAUDE_CONFIG_DIR=([^\s]+)/);
    const customDir = dirMatch ? dirMatch[1].replace(/^~/, os.homedir()) : undefined;
    const local = readLocalClaudeDailyUsage(customDir);
    const fleet = readFleetRunsDailyUsage(nodeId);
    tokens = Math.max(local.tokens, fleet.tokens);
    costUsd = local.tokens >= fleet.tokens ? local.costUsd : fleet.costUsd;
    model = local.model;
    source = local.filesScanned > 0 ? `Claude 本地账本 (${local.filesScanned} 个会话)` : '编排器本地记录';
    if (tokens === 0) note = '今日暂无 Claude 本地调用记录';
  } else if (ex === 'codearts') {
    const ca = readLocalCodeArtsDailyUsage();
    const fleet = readFleetRunsDailyUsage(nodeId);
    if (ca) {
      tokens = Math.max(ca.tokens, fleet.tokens);
      costUsd = ca.costUsd > 0 ? ca.costUsd : fleet.costUsd;
      model = ca.model;
      source = `CodeArts 本地账本 (${ca.messages} 轮对话)`;
      if (ca.costUsd === 0 && tokens > 0) note = 'CodeArts 企业/免费档账单显示 $0，Token 为真实消耗';
    } else {
      tokens = fleet.tokens;
      costUsd = fleet.costUsd;
      source = '编排器本地记录';
    }
  } else if (ex === 'codex') {
    const cx = readLocalCodexDailyUsage();
    const fleet = readFleetRunsDailyUsage(nodeId);
    if (cx) {
      tokens = Math.max(cx.tokens, fleet.tokens);
      costUsd = fleet.costUsd;
      rateLimitPercent = cx.rateLimitPercent;
      rateLimitWindow = cx.rateLimitWindow;
      rateLimitResetAt = cx.rateLimitResetAt;
      source = `Codex 本地账本 (${cx.sessions} 个会话)`;
      if (rateLimitPercent != null) {
        note = `官方${rateLimitWindow || '主窗口'}已用 ${rateLimitPercent}%${rateLimitResetAt ? `（重置于 ${new Date(rateLimitResetAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}）` : ''}`;
      }
    } else {
      tokens = fleet.tokens;
      costUsd = fleet.costUsd;
      source = '编排器本地记录';
    }
  } else {
    // Antigravity, ZCode, Gemini, PI, custom local executors
    const fleet = readFleetRunsDailyUsage(nodeId);
    tokens = Math.max(fleet.tokens, node.used_tokens_today || 0);
    costUsd = Math.max(fleet.costUsd, node.used_cost_usd_today || 0);
    source = `编排器本地统计 (今日 ${fleet.runs} 次)`;
    if (tokens === 0) note = `${node.name} 暂无外部账单接口，按编排器实际执行记录统计`;
  }

  const current = getAgentNode(nodeId);
  const realCost = costUsd > 0 ? Number(costUsd.toFixed(4)) : (current?.used_cost_usd_today ?? 0);

  // Enforce daily limits & Codex provider 100% rate limit automatically
  const tokenExceeded = (current?.daily_max_tokens ?? 0) > 0 && tokens >= (current?.daily_max_tokens ?? 0);
  const costExceeded = (current?.daily_max_cost_usd ?? 0) > 0 && realCost >= (current?.daily_max_cost_usd ?? 0);
  const providerRateLimited = rateLimitPercent != null && rateLimitPercent >= 100;

  const patch: Record<string, any> = {
    used_tokens_today: Math.round(tokens),
    used_cost_usd_today: realCost,
    last_heartbeat_at: nowIso,
  };
  if (current && current.status !== 'disabled' && current.status !== 'offline') {
    if (tokenExceeded || costExceeded || providerRateLimited) {
      patch.status = 'quota_exhausted';
      if (providerRateLimited) {
        patch.last_error = `官方限额窗口已满 (100%)${rateLimitResetAt ? `，预计 ${new Date(rateLimitResetAt).toLocaleTimeString('zh-CN')} 重置` : ''}`;
      }
    } else if (current.status === 'quota_exhausted') {
      const runsOk = !(current.daily_max_runs > 0 && current.used_runs_today >= current.daily_max_runs);
      if (runsOk) patch.status = 'online';
    }
  }

  updateAgentNode(nodeId, patch);
  saveNodeLiveQuota(nodeId, {
    source,
    tokens: Math.round(tokens),
    costUsd: realCost,
    model,
    rateLimitPercent,
    rateLimitWindow,
    rateLimitResetAt,
    syncedAt: nowIso,
    note,
  });

  return {
    ok: true,
    source,
    tokens: Math.round(tokens),
    costUsd: realCost,
    model,
    rateLimitPercent,
    rateLimitResetAt,
    note,
  };
}

/** Sync usage across all non-disabled nodes in parallel. */
export async function syncAllNodesUsage(): Promise<Array<{ nodeId: string; name: string; result: UsageSyncResult }>> {
  const nodes = listAgentNodes().filter(n => n.status !== 'disabled');
  return Promise.all(
    nodes.map(async n => ({
      nodeId: n.id,
      name: n.name,
      result: await syncNodeUsage(n.id),
    }))
  );
}
