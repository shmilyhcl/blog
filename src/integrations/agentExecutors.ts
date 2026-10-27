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
 *
 * Additional agents can be registered without touching code: set the
 * `custom_agent_executors` setting to a JSON array of
 *   [{ "id": "gemini", "name": "Gemini CLI", "command": "gemini -p", "args": "", "description": "…" }]
 * (id must match ^[a-z0-9][a-z0-9_-]{0,31}$ and not collide with built-ins;
 * `command` is split on whitespace — first token is the binary, the rest are
 * leading flags). Custom executors always run through the generic adapter.
 *
 * Generic dispatch can optionally run inside a Docker container by setting
 * `dispatch_docker_image` (or env DISPATCH_DOCKER_IMAGE). The run's working
 * directory is mounted at /workspace; extra docker flags go in
 * `dispatch_docker_extra_args` (e.g. "-e OPENAI_API_KEY --network=none").
 * The claude-supervised pipeline always runs on the host.
 */
import { execSync, spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { getRun, updateRun, createLog, getSetting } from '../db/sqlite';
import { trackRunOutcome } from '../agent/metrics';
import { findDangerousMarkers } from '../safetyRules';

export type KnownExecutorId = 'claude' | 'codex' | 'pi';
export type ExecutorId = string;

interface ExecutorSpec {
  id: ExecutorId;
  name: string;
  binary: string;
  /** Default CLI flags before the prompt (prompt is piped to stdin). */
  defaultArgs: string;
  description: string;
  /** true → registered via the `custom_agent_executors` setting */
  custom?: boolean;
}

const BUILTIN_SPECS: ExecutorSpec[] = [
  { id: 'claude', name: 'Claude Code', binary: 'claude', defaultArgs: '--print', description: '深度监督流水线（流式安全评审 + 轮次评估 + 交付门）' },
  { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', defaultArgs: 'exec -', description: '通用执行器：stdin 提示词，stdout 结果' },
  { id: 'pi', name: 'PI Agent', binary: 'pi', defaultArgs: '', description: '通用执行器：stdin 提示词，stdout 结果' },
];

export interface CustomExecutorConfig {
  id: string;
  name?: string;
  /** First token is the binary; remaining tokens become leading flags. */
  command: string;
  /** Extra flags appended after the command tokens (before stdin prompt). */
  args?: string;
  description?: string;
}

/**
 * Parse and validate the `custom_agent_executors` setting. Invalid entries
 * are skipped silently (never throw — a bad config must not kill dispatch).
 */
export function parseCustomExecutors(raw: string | undefined | null): ExecutorSpec[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];

  const seen = new Set<string>(BUILTIN_SPECS.map(s => s.id));
  const out: ExecutorSpec[] = [];
  for (const item of parsed.slice(0, 20)) {
    const cfg = item as Partial<CustomExecutorConfig> | null;
    const id = String(cfg?.id || '').trim().toLowerCase();
    const command = String(cfg?.command || '').trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) continue;
    if (seen.has(id) || !command) continue;
    seen.add(id);
    const [binary, ...commandFlags] = command.split(/\s+/);
    const tail = String(cfg?.args || '').trim();
    out.push({
      id,
      name: String(cfg?.name || id),
      binary,
      defaultArgs: [...commandFlags, tail].filter(Boolean).join(' '),
      description: String(cfg?.description || '通用执行器：stdin 提示词，stdout 结果'),
      custom: true,
    });
  }
  return out;
}

/** Built-in specs plus registered custom executors (settings-driven). */
function listExecutorSpecs(): ExecutorSpec[] {
  let raw = '';
  try { raw = getSetting('custom_agent_executors', ''); } catch { /* db unavailable in some contexts */ }
  return [...BUILTIN_SPECS, ...parseCustomExecutors(raw)];
}

/** True when `id` is a built-in or a registered custom executor. */
export function isRegisteredExecutor(id: string): boolean {
  return listExecutorSpecs().some(s => s.id === id);
}

let scanCache: { at: number; result: AgentExecutorInfo[] } | null = null;
const SCAN_TTL_MS = 30_000;

export interface AgentExecutorInfo {
  id: ExecutorId;
  name: string;
  binary: string;
  args: string;
  available: boolean;
  deep: boolean; // true → agentRunner supervised pipeline
  description: string;
  custom?: boolean;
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
  const result = listExecutorSpecs().map(spec => {
    const override = getSetting(`agentExecArgs_${spec.id}`, '').trim();
    return {
      id: spec.id,
      name: spec.name,
      binary: spec.binary,
      args: override || spec.defaultArgs,
      available: detectBinary(spec.binary),
      deep: spec.id === 'claude',
      description: spec.description,
      ...(spec.custom ? { custom: true } : {}),
    };
  });
  scanCache = { at: Date.now(), result };
  return result;
}

// ─── Optional Docker isolation for generic dispatch ───────────────────────

export interface DockerIsolationConfig {
  image: string;
  extraArgs: string[];
}

/** Resolve the docker-isolation config: settings first, env as fallback. */
export function resolveDockerIsolation(): DockerIsolationConfig {
  let image = '';
  let extraRaw = '';
  try {
    image = getSetting('dispatch_docker_image', '').trim();
    extraRaw = getSetting('dispatch_docker_extra_args', '').trim();
  } catch { /* db unavailable in some contexts */ }
  if (!image && process.env.DISPATCH_DOCKER_IMAGE) image = process.env.DISPATCH_DOCKER_IMAGE.trim();
  if (!extraRaw && process.env.DISPATCH_DOCKER_EXTRA_ARGS) extraRaw = process.env.DISPATCH_DOCKER_EXTRA_ARGS.trim();
  return { image, extraArgs: extraRaw.split(/\s+/).filter(Boolean) };
}

export interface GenericAgentCommand {
  command: string;
  argv: string[];
  isolated: boolean;
}

/**
 * Build the final command line for a generic agent run. Without a docker
 * image (or without a workingDir to mount) the CLI runs directly on the
 * host; otherwise it is wrapped in `docker run --rm -i` with the working
 * dir mounted at /workspace and the current uid:gid so container-written
 * files stay owned by the host user.
 */
export function buildGenericAgentCommand(
  binary: string,
  args: string[],
  opts: { workingDir?: string; docker: DockerIsolationConfig }
): GenericAgentCommand {
  if (!opts.docker.image || !opts.workingDir) {
    return { command: binary, argv: args, isolated: false };
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  const gid = typeof process.getgid === 'function' ? process.getgid() : undefined;
  const argv = ['run', '--rm', '-i'];
  if (uid !== undefined && gid !== undefined) argv.push('--user', `${uid}:${gid}`);
  argv.push('-v', `${opts.workingDir}:/workspace`, '-w', '/workspace');
  argv.push(...opts.docker.extraArgs);
  argv.push(opts.docker.image, binary, ...args);
  return { command: 'docker', argv, isolated: true };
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
  executorId: ExecutorId,
  prompt: string,
  workingDir: string | undefined,
  timeoutSec: number
): Promise<GenericRunResult> {
  const spec = listExecutorSpecs().find(s => s.id === executorId) || BUILTIN_SPECS[0];
  const override = getSetting(`agentExecArgs_${spec.id}`, '').trim();
  const args = (override || spec.defaultArgs).split(/\s+/).filter(Boolean);
  const cmd = buildGenericAgentCommand(spec.binary, args, {
    workingDir,
    docker: resolveDockerIsolation(),
  });

  // Secrets never reach third-party agent CLIs (for docker runs the container
  // env is intentionally minimal — pass keys via dispatch_docker_extra_args).
  const env: NodeJS.ProcessEnv = { FORCE_COLOR: '0', CI: '1' };
  if (!cmd.isolated) {
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (/API_KEY|APIKEY|_TOKEN|_SECRET|_PASSWORD|PRIVATE_KEY/i.test(k)) continue;
      env[k] = v;
    }
  }

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd.command, cmd.argv, {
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
        ? `无法启动 ${cmd.command}: ${err.message}`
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

  const executorId = (run.executor || 'codex') as ExecutorId;
  const spec = listExecutorSpecs().find(s => s.id === executorId);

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

  const isolation = resolveDockerIsolation();
  const isolationNote = isolation.image && run.workingDir
    ? `｜🐳 Docker 隔离: ${isolation.image}`
    : '';
  log('system', `🤖 通用执行器启动: ${spec.name} (${spec.binary} ${(getSetting(`agentExecArgs_${spec.id}`, '').trim() || spec.defaultArgs).trim()}${isolationNote})${spec.custom ? '［自定义执行器］' : ''}`);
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
