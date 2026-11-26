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
import os from 'os';
import { getRun, updateRun, createLog, getSetting, recordAgentNodeUsage } from '../db/sqlite';
import { trackRunOutcome } from '../agent/metrics';
import { findDangerousMarkers } from '../safetyRules';
import { classifyAgentError, isSoftFailureOutput } from '../services/agentDiagnostics';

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

const ZCODE_APP_CLI = '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs';
const ZCODE_APP_PROVIDER_CFG = '/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json';
const CODEARTS_LOCAL_CLI = path.join(os.homedir(), '.codeartsdoer', 'installers', 'codearts');

const BUILTIN_SPECS: ExecutorSpec[] = [
  { id: 'claude', name: 'Claude Code', binary: 'claude', defaultArgs: '--print', description: '深度监督流水线（流式安全评审 + 轮次评估 + 交付门）' },
  { id: 'antigravity', name: 'Antigravity CLI', binary: 'agy', defaultArgs: '-p', description: 'Google Antigravity 终端 Agent（agy -p 无头模式）' },
  { id: 'codearts', name: 'CodeArts CLI', binary: fs.existsSync(CODEARTS_LOCAL_CLI) ? CODEARTS_LOCAL_CLI : 'codearts', defaultArgs: 'run --auto', description: '华为云 CodeArts Doer 终端 Agent（codearts run --auto 无头模式；需配置 CODEARTS_CLI_AK/SK 并信任工作目录）' },
  { id: 'zcode', name: 'ZCode CLI', binary: fs.existsSync(ZCODE_APP_CLI) ? ZCODE_APP_CLI : 'zcode', defaultArgs: '-p', description: 'ZCode 终端 Agent（自动注入 ZCode.app 内置 provider 配置）' },
  { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', defaultArgs: 'exec -', description: '通用执行器：stdin 提示词，stdout 结果' },
  { id: 'pi', name: 'PI Agent', binary: 'pi', defaultArgs: '', description: '通用执行器：stdin 提示词，stdout 结果' },
];

/** Resolve the executable path/name for a known executor id (handles non-PATH installers like ~/.codeartsdoer). */
export function resolveExecutorBinary(executorId: string): string {
  const spec = listExecutorSpecs().find(s => s.id === executorId);
  if (spec) return spec.binary;
  return DISCOVERY_CANDIDATES.find(c => c.id === executorId)?.binary || executorId || 'claude';
}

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
export { detectBinary };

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

// ─── Discovery catalog (fleet center: unified agent discovery) ────────────

/**
 * Candidate agent CLIs the global AgentFleetPanel can auto-discover on this
 * machine or on a remote SSH host. Superset of the executable specs above:
 * some entries (e.g. hermes) have no one-shot headless mode yet and are
 * discovery-only until their ACP story lands. `headlessArgs` is the default
 * one-shot invocation (prompt arrives via stdin) — `command_override` on an
 * AgentNode always wins over these defaults.
 */
export interface AgentInstallInfo {
  command: string;
  docsUrl?: string;
  note?: string;
}

export interface AgentDiscoveryCandidate {
  id: string;
  name: string;
  binary: string;
  /** Alternative binary names shipped by the same product (e.g. workbuddy↔codebuddy). */
  aliases?: string[];
  /** Local config dirs (relative to $HOME) hinting an installed/logged-in CLI. */
  configDirs: string[];
  headlessArgs: string;
  note: string;
  /** Verified install command (official package) for the install-assist flow. */
  install?: AgentInstallInfo;
}

export const DISCOVERY_CANDIDATES: AgentDiscoveryCandidate[] = [
  { id: 'claude', name: 'Claude Code', binary: 'claude', configDirs: ['.claude'], headlessArgs: '--print', note: '本工作台一等公民：深度监督流水线', install: { command: 'npm install -g @anthropic-ai/claude-code' } },
  { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', configDirs: ['.codex'], headlessArgs: 'exec -', note: 'stdin 提示词，stdout 结果', install: { command: 'npm install -g @openai/codex' } },
  { id: 'gemini', name: 'Gemini CLI', binary: 'gemini', configDirs: ['.gemini'], headlessArgs: '-p', note: 'Google 账号免费档', install: { command: 'npm install -g @google/gemini-cli' } },
  { id: 'qwen', name: 'Qwen Code', binary: 'qwen', configDirs: ['.qwen'], headlessArgs: '-p', note: '阿里 Qwen OAuth 免费额度', install: { command: 'npm install -g @qwen-code/qwen-code' } },
  { id: 'antigravity', name: 'Antigravity CLI', binary: 'agy', aliases: ['antigravity'], configDirs: ['.antigravity'], headlessArgs: '-p', note: 'Google 官方终端 Agent（agy -p 无头模式，本机已装 v1.1.25）', install: { command: 'npm install -g @google/antigravity-cli', docsUrl: 'https://antigravity.google/docs/install' } },
  { id: 'codearts', name: 'CodeArts CLI', binary: fs.existsSync(CODEARTS_LOCAL_CLI) ? CODEARTS_LOCAL_CLI : 'codearts', aliases: ['codearts-cli'], configDirs: ['.codeartsdoer'], headlessArgs: 'run --auto', note: '华为云 CodeArts Doer 终端 Agent（codearts run --auto；无头运行需配置 CODEARTS_CLI_AK / CODEARTS_CLI_SK 并信任工作目录）' },
  { id: 'dsh', name: 'DeepSeek Harness', binary: 'dsh', configDirs: ['.dsh'], headlessArgs: '--profile headless', note: '一次性任务；stdout 静默，日志在 ~/.dsh/sessions', install: { command: 'npm install -g @deepseek-ai/dsh', docsUrl: 'https://github.com/deepseek-ai/deepseek-harness' } },
  { id: 'codebuddy', name: 'CodeBuddy (Work Buddy)', binary: 'codebuddy', aliases: ['workbuddy'], configDirs: ['.codebuddy'], headlessArgs: '-p -y', note: '腾讯 WorkBuddy 生态 CLI', install: { command: 'npm install -g @tencent-ai/codebuddy-code', docsUrl: 'https://www.npmjs.com/package/@tencent-ai/codebuddy-code' } },
  { id: 'zcode', name: 'ZCode', binary: 'zcode', configDirs: ['.zcode'], headlessArgs: '-p', note: 'claude 系范式，以实测为准' },
  { id: 'trae', name: 'Trae CLI', binary: 'trae', configDirs: ['.trae'], headlessArgs: '', note: '无头参数待实测，可用自定义命令兜底' },
  { id: 'hermes', name: 'Hermes Agent', binary: 'hermes', configDirs: ['.hermes'], headlessArgs: '', note: '暂无 -p 无头模式（ACP #569）——仅发现展示，暂不建议派发', install: { command: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash', docsUrl: 'https://hermes-agent.nousresearch.com/docs/zh-Hans/getting-started/installation', note: '官方安装脚本；装完仍无 -p 模式' } },
  { id: 'pi', name: 'PI Agent', binary: 'pi', configDirs: ['.pi'], headlessArgs: '', note: 'stdin 提示词，stdout 结果' },
  { id: 'kimi', name: 'Kimi CLI', binary: 'kimi', configDirs: ['.kimi'], headlessArgs: '', note: '无头参数待实测' },
];

/**
 * Default one-shot CLI flags for an executor id: per-executor setting
 * override → built-in/custom spec → discovery catalog. Single source used by
 * both the local generic adapter and the fleet SSH runner.
 */
export function getExecutorDefaultArgs(executorId: string): string {
  try {
    const override = getSetting(`agentExecArgs_${executorId}`, '').trim();
    if (override) return override;
  } catch { /* db unavailable — fall through */ }
  const spec = listExecutorSpecs().find(s => s.id === executorId);
  if (spec) return spec.defaultArgs;
  return DISCOVERY_CANDIDATES.find(c => c.id === executorId)?.headlessArgs ?? '';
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
  const passPromptAsArg =
    ((spec.binary === 'agy' || spec.id === 'zcode') && args[args.length - 1] === '-p') ||
    (spec.id === 'codearts' && args[0] === 'run');
  const finalArgs = passPromptAsArg ? [...args, prompt] : args;
  const cmd = buildGenericAgentCommand(spec.binary, finalArgs, {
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
    if (spec.id === 'zcode' && fs.existsSync(ZCODE_APP_PROVIDER_CFG) && !env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE) {
      env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = ZCODE_APP_PROVIDER_CFG;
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

    if (!passPromptAsArg) {
      child.stdin.write(prompt);
    }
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

  const isSoftFailure = isSoftFailureOutput(spec.id, result.output);
  const assignedNodeId = (run as any).node_id || (run as any).nodeId;
  const estimatedTokens = Math.max(100, Math.round((run.targetGoal.length + result.output.length) / 4));
  const estimatedCostUsd = Number((estimatedTokens * 0.000003).toFixed(4));

  if (result.exitCode === 0 && !result.timedOut && !isSoftFailure) {
    log('claude_text', `📥 ${spec.name} 输出:\n${result.output.slice(0, 8000) || '(无输出)'}`);
    // Heuristic post-hoc safety net: generic executors are not supervised
    // in-flight, so dangerous markers in a "successful" output send the run
    // to failed + review instead of being trusted blindly.
    const dangerHits = findDangerousMarkers(result.output);
    if (dangerHits.length > 0) {
      log('error', `🚨 ${spec.name} 输出中发现危险操作标记（${dangerHits.slice(0, 3).join('、')}），已标记为失败等待人工复核。`, { isSafe: false });
      updateRun({ id: runId, status: 'failed', currentTokens: estimatedTokens });
      if (assignedNodeId) {
        try { recordAgentNodeUsage(assignedNodeId, { tokens: estimatedTokens, costUsd: estimatedCostUsd, success: false }); } catch {}
      }
      trackRunOutcome(false);
      return;
    }
    log('result', result.output.slice(0, 400) || `${spec.name} 执行完成（无输出）`);
    updateRun({ id: runId, status: 'completed', currentTokens: estimatedTokens });
    if (assignedNodeId) {
      try {
        recordAgentNodeUsage(assignedNodeId, { tokens: estimatedTokens, costUsd: estimatedCostUsd, success: true });
        const { updateAgentNode } = await import('../db/sqlite');
        updateAgentNode(assignedNodeId, { last_error: null });
      } catch {}
    }
    trackRunOutcome(true);
  } else {
    const diag = classifyAgentError(
      result.timedOut ? `执行超时（限制 ${run.maxTime}s）` : result.output,
      spec.id,
      { workingDir: run.workingDir, exitCode: result.exitCode }
    );
    const reason = result.timedOut
      ? `执行超时（限制 ${run.maxTime}s）`
      : isSoftFailure
        ? `${spec.name} ${diag.title}`
        : `${spec.name} 退出码 ${result.exitCode ?? '信号终止'}`;
    log('claude_text', `📥 ${spec.name} 输出:\n${result.output.slice(0, 4000) || '(无输出)'}`, { isSafe: false });
    log('error', `${reason}\n${result.output.slice(-1500)}`);
    log('system', `💡 故障诊断 [${diag.badge}]：${diag.hint}`);

    if (assignedNodeId) {
      try {
        recordAgentNodeUsage(assignedNodeId, { tokens: estimatedTokens, costUsd: estimatedCostUsd, success: false });
        const { updateAgentNode, addFleetEvent } = await import('../db/sqlite');
        const errText = `${diag.badge} ${diag.title}：${diag.hint}`;
        if (diag.recommendedStatus === 'offline' || diag.recommendedStatus === 'quota_exhausted') {
          updateAgentNode(assignedNodeId, {
            status: diag.recommendedStatus,
            last_error: errText,
          });
          addFleetEvent(
            diag.recommendedStatus === 'quota_exhausted' ? 'quota_exhausted' : 'node_offline',
            `${diag.badge}：${spec.name}`,
            diag.hint,
            undefined,
            (run as any).card_id || undefined,
            assignedNodeId
          );
        } else {
          updateAgentNode(assignedNodeId, { last_error: errText });
        }
      } catch { /* best effort */ }
    }

    updateRun({ id: runId, status: 'failed', currentTokens: estimatedTokens });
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
