/**
 * Local coding-agent executors — scan the host for known agent CLIs
 * (Claude Code, Codex, PI, …) and run board-dispatched tasks through them.
 *
 * Two execution paths exist:
 *  - claude: the deep supervised pipeline in agentRunner (stream-json, safety
 *    reviews, round evaluator). Chosen when executor is 'claude'.
 *  - generic: a uniform spawn adapter for any CLI agent — prompt via stdin,
 *    capture stdout, exit code decides the outcome. Used for codex/pi/…
 *    Command templates are overridable per agent via the setting
 *    `agentExecArgs_<id>` (space-separated flags; prompt goes to stdin).
 */
import { execSync, spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { getRun, updateRun, createLog, getSetting } from '../db/sqlite';
import { trackRunOutcome } from '../agent/metrics';
import { findDangerousMarkers } from '../safetyRules';

export type KnownExecutorId = 'claude' | 'codex' | 'pi';

interface ExecutorSpec {
  id: KnownExecutorId;
  name: string;
  binary: string;
  /** Default CLI flags before the prompt (prompt is piped to stdin). */
  defaultArgs: string;
  description: string;
}

const EXECUTOR_SPECS: ExecutorSpec[] = [
  { id: 'claude', name: 'Claude Code', binary: 'claude', defaultArgs: '--print', description: '深度监督流水线（流式安全评审 + 轮次评估 + 交付门）' },
  { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', defaultArgs: 'exec -', description: '通用执行器：stdin 提示词，stdout 结果' },
  { id: 'pi', name: 'PI Agent', binary: 'pi', defaultArgs: '', description: '通用执行器：stdin 提示词，stdout 结果' },
];

let scanCache: { at: number; result: AgentExecutorInfo[] } | null = null;
const SCAN_TTL_MS = 30_000;

export interface AgentExecutorInfo {
  id: KnownExecutorId;
  name: string;
  binary: string;
  args: string;
  available: boolean;
  deep: boolean; // true → agentRunner supervised pipeline
  description: string;
}

function detectBinary(binary: string): boolean {
  try {
    execSync(`which ${JSON.stringify(binary)}`, { encoding: 'utf8', timeout: 3000, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/** Scan PATH for known agent CLIs (cached 30s). */
export function listAgentExecutors(force = false): AgentExecutorInfo[] {
  if (!force && scanCache && Date.now() - scanCache.at < SCAN_TTL_MS) {
    return scanCache.result;
  }
  const result = EXECUTOR_SPECS.map(spec => {
    const override = getSetting(`agentExecArgs_${spec.id}`, '').trim();
    return {
      id: spec.id,
      name: spec.name,
      binary: spec.binary,
      args: override || spec.defaultArgs,
      available: detectBinary(spec.binary),
      deep: spec.id === 'claude',
      description: spec.description,
    };
  });
  scanCache = { at: Date.now(), result };
  return result;
}

export interface GenericRunResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
}

/**
 * Run a prompt through a generic (non-claude) agent CLI.
 * The prompt is written to stdin; stdout is captured (tail-capped).
 */
export function runGenericAgentCli(
  executorId: KnownExecutorId,
  prompt: string,
  workingDir: string | undefined,
  timeoutSec: number
): Promise<GenericRunResult> {
  const spec = EXECUTOR_SPECS.find(s => s.id === executorId) || EXECUTOR_SPECS[0];
  const override = getSetting(`agentExecArgs_${spec.id}`, '').trim();
  const args = (override || spec.defaultArgs).split(/\s+/).filter(Boolean);

  // Secrets never reach third-party agent CLIs.
  const env: NodeJS.ProcessEnv = { FORCE_COLOR: '0', CI: '1' };
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/API_KEY|APIKEY|_TOKEN|_SECRET|_PASSWORD|PRIVATE_KEY/i.test(k)) continue;
    env[k] = v;
  }

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(spec.binary, args, {
        cwd: workingDir || process.cwd(),
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e: any) {
      resolve({ exitCode: -1, output: `spawn 失败: ${e?.message || e}`, timedOut: false });
      return;
    }

    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* already dead */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already dead */ } }, 5000).unref?.();
    }, Math.max(timeoutSec, 10) * 1000);
    timer.unref?.();

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });

    const settle = (exitCode: number | null, customOutput?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const tail = customOutput !== undefined
        ? customOutput
        : (stdout + (stderr ? `\n[stderr]\n${stderr}` : '')).trim();
      resolve({ exitCode, output: tail.slice(-16_000), timedOut });
    };

    // spawn() can fail asynchronously (ENOENT) — 'error' alone never fires exit.
    child.on('error', (err: Error) => {
      const msg = (!stdout && !stderr)
        ? `无法启动 ${spec.binary}: ${err.message}`
        : (stdout + (stderr ? `\n[stderr]\n${stderr}` : '')).trim();
      settle(-1, msg);
    });
    child.on('exit', (code) => settle(code));

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

/**
 * Full generic-executor run lifecycle for a board-dispatched task:
 * logs the prompt, runs the CLI, writes the outcome into the run + logs.
 * `extraContext` carries acceptance criteria / checklist context.
 */
export async function runGenericAgentStep(runId: string): Promise<void> {
  const run = getRun(runId);
  if (!run || run.status !== 'running') return;

  const executorId = (run.executor || 'codex') as KnownExecutorId;
  const spec = EXECUTOR_SPECS.find(s => s.id === executorId);

  const log = (sender: string, message: string, extra?: any) => createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId, sender, message,
    isSafe: true, requiresApproval: false, isApproved: true,
    timestamp: new Date().toISOString(), ...extra,
  });

  if (!spec) {
    updateRun({ id: runId, status: 'failed' });
    log('system', `未知执行器: ${executorId}`);
    return;
  }

  if (run.workingDir && !fs.existsSync(run.workingDir)) {
    try { fs.mkdirSync(run.workingDir, { recursive: true }); } catch { /* surface below */ }
  }

  log('system', `🤖 通用执行器启动: ${spec.name} (${spec.binary} ${(getSetting(`agentExecArgs_${spec.id}`, '').trim() || spec.defaultArgs).trim()})`);
  log('agent_to_claude', `📤 发送给 ${spec.name}:\n${run.targetGoal}`);

  updateRun({ id: runId, currentChats: 1 });
  const result = await runGenericAgentCli(executorId, run.targetGoal, run.workingDir, run.maxTime);

  if (result.exitCode === 0 && !result.timedOut) {
    log('claude_text', `📥 ${spec.name} 输出:\n${result.output.slice(0, 8000) || '(无输出)'}`);
    // Heuristic post-hoc safety net: generic executors are not supervised
    // in-flight, so dangerous markers in a "successful" output send the run
    // to failed + review instead of being trusted blindly.
    const dangerHits = findDangerousMarkers(result.output);
    if (dangerHits.length > 0) {
      log('error', `🚨 ${spec.name} 输出中发现危险操作标记（${dangerHits.slice(0, 3).join('、')}），已标记为失败等待人工复核。`, { isSafe: false });
      updateRun({ id: runId, status: 'failed' });
      trackRunOutcome(false);
      return;
    }
    log('result', result.output.slice(0, 400) || `${spec.name} 执行完成（无输出）`);
    updateRun({ id: runId, status: 'completed', currentTokens: Math.round(result.output.length / 4) });
    trackRunOutcome(true);
  } else {
    const reason = result.timedOut
      ? `执行超时（限制 ${run.maxTime}s）`
      : `${spec.name} 退出码 ${result.exitCode ?? '信号终止'}`;
    log('claude_text', `📥 ${spec.name} 输出:\n${result.output.slice(0, 4000) || '(无输出)'}`, { isSafe: false });
    log('error', `${reason}\n${result.output.slice(-1500)}`);
    updateRun({ id: runId, status: 'failed' });
    trackRunOutcome(false);
  }
}

/** Resolve the working dir for a board dispatch the same way server.ts does. */
export function resolveDispatchWorkingDir(workingDir: string | undefined): string {
  const assetsRoot = process.env.ASSETS_DIR
    ? path.resolve(process.env.ASSETS_DIR)
    : path.resolve(process.cwd(), 'agent-projects');
  return workingDir
    ? (path.isAbsolute(workingDir) ? workingDir : path.resolve(assetsRoot, workingDir))
    : assetsRoot;
}
