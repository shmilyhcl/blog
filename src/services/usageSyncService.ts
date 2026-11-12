/**
 * Real quota backflow (M5 真实额度) — replace estimated daily usage with the
 * machine's ACTUAL consumption read via `ccusage` (reads the Claude CLI JSONL
 * ledger on that machine). Machine-level semantics: 每机每日限额 counts ALL
 * usage on that machine, not just fleet-dispatched tasks.
 *
 * Runs `ccusage daily --json` (installed) with an npx fallback, parses the
 * today entry, and overwrites used_tokens_today / used_cost_usd_today
 * (used_runs_today stays fleet-owned). Async spawn — never blocks the loop.
 */
import { spawn } from 'child_process';
import { getAgentNode, updateAgentNode } from '../db/sqlite';

const PATH_PREFIX = 'export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/bin:$HOME/.cargo/bin";';
const USAGE_CMD = `${PATH_PREFIX} if command -v ccusage >/dev/null 2>&1; then ccusage daily --json; else npx -y ccusage@latest daily --json; fi`;

export interface UsageSyncResult {
  ok: boolean;
  tokens?: number;
  costUsd?: number;
  output?: string;
  error?: string;
}

function runRemote(cmd: string, host: string, port: number, sshOptions?: string | null, timeoutMs = 120_000): Promise<{ exitCode: number | null; output: string; stderr?: string }> {
  return new Promise((resolve) => {
    const argv = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', '-p', String(port)];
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
    const finish = (code: number | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ exitCode: code, output: stdout.trim().slice(-200_000), stderr: stderr.trim().slice(-2000) }); } };
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* dead */ } finish(-1); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', (err) => { stderr += `\n${err.message}`; finish(-1); });
    child.on('exit', (code) => finish(code));
  });
}

/** Extract the first balanced JSON value (object or array) from noisy CLI
 *  output (npx banners, progress lines) — brace-matching, string-aware. */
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

/** Parse ccusage `daily --json` output → today's {tokens, costUsd}.
 *  Tolerates non-JSON banners and any wrapper shape ({daily:[…]} / bare
 *  array); ignores dateless aggregate rows (e.g. monthly totals). */
export function parseCcusageDaily(jsonText: string): { tokens: number; costUsd: number } | null {
  try {
    const payload = extractFirstJsonValue(jsonText);
    if (!payload) return null;
    const parsed = JSON.parse(payload);
    const items: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.daily) ? parsed.daily : [];
    const dated = items.filter(i => i && typeof i.period === 'string' && /^\d{4}-\d{2}-\d{2}/.test(i.period));
    if (dated.length === 0) return null;
    const today = new Date().toLocaleDateString('sv'); // local YYYY-MM-DD
    const dayRows = dated.filter(i => i.period.startsWith(today));
    // Prefer the per-day aggregate row (agent === 'all'); per-agent rows would double count.
    const pick = dayRows.find(i => i.agent === 'all') || dayRows[0] || dated[dated.length - 1];
    const tokens = Number(pick?.dailyTokens ?? pick?.totalTokens ?? 0);
    const costUsd = Number(pick?.dailyCost ?? pick?.totalCost ?? 0);
    if (!Number.isFinite(tokens) || tokens <= 0) return null;
    return { tokens, costUsd: Number.isFinite(costUsd) ? costUsd : 0 };
  } catch {
    return null;
  }
}

/** Sync one node's real usage. Local nodes read the local ccusage. */
export async function syncNodeUsage(nodeId: string): Promise<UsageSyncResult> {
  const node = getAgentNode(nodeId);
  if (!node) return { ok: false, error: '节点不存在' };

  let result: { exitCode: number | null; output: string; stderr?: string };
  if (node.transport === 'ssh') {
    if (!node.host) return { ok: false, error: 'SSH 节点未配置 host' };
    result = await runRemote(USAGE_CMD, node.host, node.ssh_port || 22, node.ssh_options);
  } else {
    result = await new Promise((resolve) => {
      let child;
      try {
        child = spawn('sh', ['-c', USAGE_CMD], { cwd: process.cwd(), env: { ...process.env, FORCE_COLOR: '0', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e: any) {
        resolve({ exitCode: -1, output: String(e?.message || e) });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (code: number | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ exitCode: code, output: stdout.trim().slice(-200_000), stderr: stderr.trim().slice(-2000) }); } };
      const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* dead */ } finish(-1); }, 120_000);
      timer.unref?.();
      child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
      child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
      child.on('error', (err) => { stderr += `\n${err.message}`; finish(-1); });
      child.on('exit', (code) => finish(code));
    });
  }

  if (result.exitCode !== 0) {
    return { ok: false, error: `ccusage 执行失败（exit ${result.exitCode}）：${String(result.stderr || result.output).slice(-200)}` };
  }
  const usage = parseCcusageDaily(result.output);
  if (!usage) {
    return { ok: false, error: `ccusage 输出无法解析（stdout ${result.output.length}B）${result.stderr ? `；stderr: ${result.stderr.slice(-150)}` : ''}` };
  }
  // Unpriced models (e.g. GLM via claude CLI) report 0 cost in ccusage —
  // keep the fleet estimate in that case instead of erasing it with zero.
  const current = getAgentNode(nodeId);
  const realCost = usage.costUsd > 0
    ? Number(usage.costUsd.toFixed(4))
    : (current?.used_cost_usd_today ?? 0);
  updateAgentNode(nodeId, {
    used_tokens_today: Math.round(usage.tokens),
    used_cost_usd_today: realCost,
    last_heartbeat_at: new Date().toISOString(),
  });
  return { ok: true, tokens: usage.tokens, costUsd: realCost };
}
