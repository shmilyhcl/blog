import { spawn, execSync, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';

export interface DevServerLogItem {
  id: number;
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export interface AvailableScript {
  name: string;
  command: string;
  isDefault?: boolean;
}

export interface DevServerHealth {
  state: 'pending' | 'healthy' | 'unhealthy';
  httpStatus?: number;
  latencyMs?: number;
  checkedAt?: string;
  message: string;
  errorSnippet?: string;
}

export interface DevServerStatus {
  boardId: string;
  workingDir: string;
  command: string;
  status: 'stopped' | 'starting' | 'running' | 'crashed' | 'stopping';
  pid?: number;
  port?: number;
  url?: string;
  startedAt?: string;
  stoppedAt?: string;
  exitCode?: number | null;
  logCount: number;
  health?: DevServerHealth;
  cleanedStalePids?: number[];
}

interface ServerInstance {
  boardId: string;
  workingDir: string;
  command: string;
  status: 'stopped' | 'starting' | 'running' | 'crashed' | 'stopping';
  pid?: number;
  port?: number;
  lastKnownPort?: number;
  url?: string;
  startedAt?: string;
  stoppedAt?: string;
  exitCode?: number | null;
  logs: DevServerLogItem[];
  nextLogId: number;
  child?: ChildProcess;
  listeners: Set<(item: DevServerLogItem) => void>;
  statusListeners: Set<(status: DevServerStatus) => void>;
  startingTimeout?: NodeJS.Timeout;
  health?: DevServerHealth;
  cleanedStalePids?: number[];
}

const MAX_LOGS = 1000;
const instances = new Map<string, ServerInstance>();

/**
 * Regex patterns to extract local listening port from dev server outputs
 */
const PORT_PATTERNS = [
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d+)/i,
  /Local:\s+https?:\/\/[^:]+:(\d+)/i,
  /Network:\s+https?:\/\/[^:]+:(\d+)/i,
  /ready on\s+https?:\/\/[^:]+:(\d+)/i,
  /listening on\s+(?:port\s+|https?:\/\/[^:]+:)?(\d+)/i,
  /running on\s+(?:port\s+|https?:\/\/[^:]+:)?(\d+)/i,
  /server started (?:at|on)\s+(?:port\s+|https?:\/\/[^:]+:)?(\d+)/i,
  /port\s*[:=]?\s*(\d{4,5})/i,
];

function extractPort(text: string): number | null {
  for (const pattern of PORT_PATTERNS) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const p = parseInt(match[1], 10);
      if (p > 0 && p < 65536) return p;
    }
  }
  return null;
}

function getOrCreateInstance(boardId: string, workingDir: string): ServerInstance {
  let instance = instances.get(boardId);
  if (!instance) {
    instance = {
      boardId,
      workingDir,
      command: 'npm run dev',
      status: 'stopped',
      logs: [],
      nextLogId: 1,
      listeners: new Set(),
      statusListeners: new Set(),
    };
    instances.set(boardId, instance);
  } else if (workingDir && workingDir !== instance.workingDir) {
    instance.workingDir = workingDir;
  }
  return instance;
}

function appendLog(instance: ServerInstance, stream: 'stdout' | 'stderr' | 'system', text: string) {
  const item: DevServerLogItem = {
    id: instance.nextLogId++,
    timestamp: new Date().toISOString(),
    stream,
    text,
  };
  instance.logs.push(item);
  if (instance.logs.length > MAX_LOGS) {
    instance.logs.shift();
  }

  // Notify active stream subscribers
  for (const listener of instance.listeners) {
    try {
      listener(item);
    } catch {}
  }
}

function notifyStatus(instance: ServerInstance) {
  const s = toPublicStatus(instance);
  for (const listener of instance.statusListeners) {
    try {
      listener(s);
    } catch {}
  }
}

function toPublicStatus(instance: ServerInstance): DevServerStatus {
  return {
    boardId: instance.boardId,
    workingDir: instance.workingDir,
    command: instance.command,
    status: instance.status,
    pid: instance.pid,
    port: instance.port,
    url: instance.url,
    startedAt: instance.startedAt,
    stoppedAt: instance.stoppedAt,
    exitCode: instance.exitCode,
    logCount: instance.logs.length,
    ...(instance.health ? { health: instance.health } : {}),
    ...(instance.cleanedStalePids && instance.cleanedStalePids.length > 0
      ? { cleanedStalePids: instance.cleanedStalePids }
      : {}),
  };
}

/**
 * Infer the port a project's dev server is likely to bind before spawning it,
 * so we can detect & clear stale processes occupying that same port.
 */
export function detectExpectedPort(workingDir: string, command: string, lastKnownPort?: number): number | null {
  // 1. Explicit flag or env in command (e.g. --port 5173, -p 4001, PORT=4001)
  const cmdMatch = command.match(/(?:--port[=\s]+|-p\s+|PORT=)(\d{2,5})\b/i);
  if (cmdMatch) {
    const p = parseInt(cmdMatch[1], 10);
    if (p > 0 && p < 65536) return p;
  }

  // 2. Remembered port from previous run of this board
  if (lastKnownPort && lastKnownPort > 0 && lastKnownPort < 65536) {
    return lastKnownPort;
  }

  const resolved = path.resolve(workingDir || process.cwd());
  if (!fs.existsSync(resolved)) return null;

  // 3. .env.local / .env PORT=...
  for (const envFile of ['.env.local', '.env']) {
    const p = path.join(resolved, envFile);
    if (fs.existsSync(p)) {
      try {
        const m = fs.readFileSync(p, 'utf8').match(/^\s*PORT\s*=\s*["']?(\d{2,5})["']?/m);
        if (m) {
          const port = parseInt(m[1], 10);
          if (port > 0 && port < 65536) return port;
        }
      } catch {}
    }
  }

  // 4. Entrypoint source / vite.config default port
  const candidateFiles = ['src/server.js', 'src/server.ts', 'server.js', 'server.ts', 'src/index.js', 'src/index.ts', 'index.js', 'vite.config.ts', 'vite.config.js'];
  try {
    const pkgPath = path.join(resolved, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg.main === 'string' && pkg.main) candidateFiles.unshift(pkg.main);
    }
  } catch {}

  for (const rel of candidateFiles) {
    const full = path.join(resolved, rel);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, 'utf8').slice(0, 4096);
      const m =
        content.match(/process\.env\.PORT\s*\|\|\s*(\d{2,5})/) ||
        content.match(/\.listen\(\s*(\d{2,5})\b/) ||
        content.match(/\bport\s*:\s*(\d{2,5})\b/);
      if (m) {
        const port = parseInt(m[1], 10);
        if (port > 0 && port < 65536) return port;
      }
    } catch {}
  }

  return null;
}

/** Find PIDs currently listening on a local TCP port (macOS / Linux via lsof). */
export function findListeningPidsOnPort(port: number): Array<{ pid: number; command: string }> {
  if (process.platform === 'win32' || !Number.isInteger(port) || port <= 0 || port >= 65536) {
    return [];
  }
  try {
    const out = execSync(`lsof -iTCP:${port} -sTCP:LISTEN -P -n -F pc`, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const results: Array<{ pid: number; command: string }> = [];
    let currentPid: number | null = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) {
        currentPid = parseInt(line.slice(1), 10);
      } else if (line.startsWith('c') && currentPid && Number.isInteger(currentPid)) {
        if (!results.some(r => r.pid === currentPid)) {
          results.push({ pid: currentPid, command: line.slice(1) });
        }
      }
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Release a port occupied by stale processes before starting a fresh dev server.
 * Never kills our own orchestrator PID/parent or the orchestrator's own HTTP port.
 */
async function releasePortIfOccupied(port: number, instance: ServerInstance): Promise<number[]> {
  const orchestratorPort = Number(process.env.PORT) || 3000;
  if (port === orchestratorPort) {
    appendLog(instance, 'system', `⚠️ [DevServer] 端口 :${port} 为编排器自身端口，跳过自动清理`);
    return [];
  }

  const protectedPids = new Set([process.pid, process.ppid].filter(Boolean));
  const occupants = findListeningPidsOnPort(port).filter(o => !protectedPids.has(o.pid));
  if (occupants.length === 0) return [];

  const desc = occupants.map(o => `${o.command}(PID ${o.pid})`).join(', ');
  appendLog(instance, 'system', `🧹 [DevServer] 检测到端口 :${port} 已被旧进程占用 [${desc}]，正在关闭旧进程释放端口...`);

  for (const o of occupants) {
    try { process.kill(o.pid, 'SIGTERM'); } catch {}
  }

  // Wait up to 1.5s for graceful shutdown
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 120));
    const remaining = findListeningPidsOnPort(port).filter(o => !protectedPids.has(o.pid));
    if (remaining.length === 0) {
      appendLog(instance, 'system', `✅ [DevServer] 端口 :${port} 已释放`);
      return occupants.map(o => o.pid);
    }
  }

  // Force kill stragglers
  const stragglers = findListeningPidsOnPort(port).filter(o => !protectedPids.has(o.pid));
  for (const o of stragglers) {
    try { process.kill(o.pid, 'SIGKILL'); } catch {}
  }
  if (stragglers.length > 0) {
    await new Promise(r => setTimeout(r, 200));
  }
  appendLog(instance, 'system', `✅ [DevServer] 端口 :${port} 已强制释放 (PID: ${occupants.map(o => o.pid).join(', ')})`);
  return occupants.map(o => o.pid);
}

/**
 * Probe the running dev server via HTTP GET / to verify it actually serves
 * healthy responses (catches 500 DB/runtime crashes right after startup).
 */
async function probeHttpHealth(port: number, retries = 2): Promise<DevServerHealth> {
  const url = `http://127.0.0.1:${port}/`;
  let lastErr = '';

  for (let attempt = 0; attempt <= retries; attempt++) {
    const t0 = Date.now();
    try {
      const resp = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(2000),
      });
      const latencyMs = Date.now() - t0;
      const bodyText = await resp.text().catch(() => '');
      const checkedAt = new Date().toISOString();

      // Detect HTTP 5xx or JSON {"ok":false,"error":...}
      let jsonErr: string | null = null;
      if (bodyText.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(bodyText);
          if (parsed && parsed.ok === false && parsed.error) {
            jsonErr = String(parsed.error);
          }
        } catch {}
      }

      if (resp.status >= 500 || jsonErr) {
        const snippet = (jsonErr || bodyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 200);
        return {
          state: 'unhealthy',
          httpStatus: resp.status,
          latencyMs,
          checkedAt,
          message: `启动后校验异常：GET / 返回 HTTP ${resp.status}${jsonErr ? ` (${jsonErr})` : ''}`,
          errorSnippet: snippet || undefined,
        };
      }

      return {
        state: 'healthy',
        httpStatus: resp.status,
        latencyMs,
        checkedAt,
        message: `HTTP ${resp.status} 正常响应 (${latencyMs}ms)`,
      };
    } catch (e: any) {
      lastErr = String(e?.cause?.code || e?.message || e);
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 300));
      }
    }
  }

  return {
    state: 'unhealthy',
    checkedAt: new Date().toISOString(),
    message: `无法访问 http://127.0.0.1:${port}/ (${lastErr || '连接失败'})`,
    errorSnippet: lastErr || undefined,
  };
}

/** Run on-demand health verification for a board's dev server. */
export async function checkDevServerHealth(boardId: string): Promise<DevServerStatus> {
  const instance = instances.get(boardId);
  if (!instance) {
    return {
      boardId,
      workingDir: process.cwd(),
      command: 'npm run dev',
      status: 'stopped',
      logCount: 0,
    };
  }
  if (!instance.port || (instance.status !== 'running' && instance.status !== 'starting')) {
    return toPublicStatus(instance);
  }
  const health = await probeHttpHealth(instance.port, 1);
  instance.health = health;
  appendLog(
    instance,
    'system',
    health.state === 'healthy'
      ? `✅ [DevServer] 健康校验通过: ${health.message}`
      : `🚨 [DevServer] 健康校验失败: ${health.message}${health.errorSnippet ? ` — ${health.errorSnippet}` : ''}`
  );
  notifyStatus(instance);
  return toPublicStatus(instance);
}

/**
 * Inspect a project directory to discover runnable scripts
 */
export function detectAvailableScripts(workingDir: string): AvailableScript[] {
  const scripts: AvailableScript[] = [];
  const resolved = path.resolve(workingDir || process.cwd());

  if (!fs.existsSync(resolved)) {
    return [{ name: 'dev', command: 'npm run dev', isDefault: true }];
  }

  // 1. package.json
  const pkgPath = path.join(resolved, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        const order = ['dev', 'start', 'serve', 'watch', 'build', 'test'];
        const keys = Object.keys(pkg.scripts);
        // Sort keys by common priority
        keys.sort((a, b) => {
          const ai = order.indexOf(a);
          const bi = order.indexOf(b);
          if (ai !== -1 && bi !== -1) return ai - bi;
          if (ai !== -1) return -1;
          if (bi !== -1) return 1;
          return a.localeCompare(b);
        });

        let hasDefault = false;
        for (const k of keys) {
          const isDef = !hasDefault && (k === 'dev' || k === 'start');
          if (isDef) hasDefault = true;
          scripts.push({
            name: k,
            command: `npm run ${k}`,
            isDefault: isDef,
          });
        }
      }
    } catch {}
  }

  // 2. Makefile
  const makefilePath = path.join(resolved, 'Makefile');
  if (fs.existsSync(makefilePath)) {
    try {
      const content = fs.readFileSync(makefilePath, 'utf8');
      const targets = content.match(/^[a-zA-Z0-9_-]+(?=:)/gm) || [];
      for (const t of targets) {
        if (['run', 'dev', 'serve', 'start'].includes(t)) {
          scripts.push({
            name: `make ${t}`,
            command: `make ${t}`,
            isDefault: scripts.length === 0,
          });
        }
      }
    } catch {}
  }

  // 3. Cargo.toml
  if (fs.existsSync(path.join(resolved, 'Cargo.toml'))) {
    scripts.push({
      name: 'cargo run',
      command: 'cargo run',
      isDefault: scripts.length === 0,
    });
  }

  // 4. Python
  if (fs.existsSync(path.join(resolved, 'requirements.txt')) || fs.existsSync(path.join(resolved, 'pyproject.toml'))) {
    if (fs.existsSync(path.join(resolved, 'main.py'))) {
      scripts.push({ name: 'python main.py', command: 'python main.py', isDefault: scripts.length === 0 });
    } else if (fs.existsSync(path.join(resolved, 'app.py'))) {
      scripts.push({ name: 'python app.py', command: 'python app.py', isDefault: scripts.length === 0 });
    }
  }

  // 5. Fallback defaults if none discovered
  if (scripts.length === 0) {
    scripts.push({ name: 'dev', command: 'npm run dev', isDefault: true });
    scripts.push({ name: 'start', command: 'npm start' });
  }

  // Ensure exactly one script has isDefault
  if (!scripts.some(s => s.isDefault)) {
    scripts[0].isDefault = true;
  }

  return scripts;
}

/**
 * Start a long-running dev server in the board's workingDir
 */
/**
 * Guardrail for dev-server command execution.
 * Allows common package managers, build runners, and dev runtimes.
 * Strictly forbids command chaining, shell substitution, redirections, or destructive commands.
 */
export function isSafeDevServerCommand(cmd: string): boolean {
  if (!cmd || cmd.length > 200) return false;
  // Strip balanced quoted strings to evaluate shell chaining/redirection operators
  const unquoted = cmd.replace(/"[^"]*"/g, '').replace(/'[^']*'/g, '');
  if (/[;&|<>`$]/.test(unquoted)) return false; // no chaining, pipe, redirect, substitution
  if (/(^|\s)(sudo|rm|dd|mkfs|curl|wget|nc|ssh\b)/i.test(cmd)) return false;
  return /^(npm|pnpm|yarn|bun|node|npx|vite|python3?|make|cargo|go|dotnet|mvn|gradle|ruby|php)\b/.test(cmd.trim());
}

export async function startDevServer(
  boardId: string,
  workingDir: string,
  rawCommand?: string
): Promise<DevServerStatus> {
  const instance = getOrCreateInstance(boardId, workingDir);

  // If already running, verify it's still alive and return current status
  if (instance.status === 'running' || instance.status === 'starting') {
    return toPublicStatus(instance);
  }

  if (rawCommand && !isSafeDevServerCommand(rawCommand.trim())) {
    throw new Error(`非法的服务启动命令 (禁止包含重定向、管道、替换或未允许的执行指令): ${rawCommand.slice(0, 80)}`);
  }

  const scripts = detectAvailableScripts(instance.workingDir);
  const command = rawCommand?.trim() || instance.command || scripts.find(s => s.isDefault)?.command || 'npm run dev';
  if (!isSafeDevServerCommand(command)) {
    throw new Error(`启动命令未通过安全校验: ${command.slice(0, 80)}`);
  }
  instance.command = command;
  instance.status = 'starting';
  instance.port = undefined;
  instance.url = undefined;
  instance.exitCode = null;
  instance.startedAt = new Date().toISOString();
  instance.stoppedAt = undefined;
  instance.health = { state: 'pending', message: '等待端口就绪并进行健康校验...' };
  instance.cleanedStalePids = undefined;

  // Step 1: Pre-start port conflict detection & stale process cleanup
  const expectedPort = detectExpectedPort(instance.workingDir, command, instance.lastKnownPort);
  if (expectedPort) {
    const killed = await releasePortIfOccupied(expectedPort, instance);
    if (killed.length > 0) {
      instance.cleanedStalePids = killed;
    }
  }

  appendLog(instance, 'system', `🚀 [DevServer] 正在启动服务: ${command} (工作目录: ${instance.workingDir})`);
  notifyStatus(instance);

  let retriedAfterEaddrinuse = false;

  const spawnAndWatch = () => {
    let stderrCombined = '';
    let healthTriggered = false;

    const triggerHealthCheck = (port: number) => {
      if (healthTriggered) return;
      healthTriggered = true;
      instance.port = port;
      instance.lastKnownPort = port;
      instance.url = `http://localhost:${port}`;
      instance.status = 'running';
      instance.health = { state: 'pending', message: `端口 :${port} 已就绪，正在执行 HTTP 健康校验...` };
      appendLog(instance, 'system', `🌐 [DevServer] 探测到服务已在端口 :${port} 就绪: ${instance.url}`);
      notifyStatus(instance);

      void probeHttpHealth(port, 2).then((health) => {
        // Ignore stale health result if server already stopped/restarted
        if (instance.port !== port || (instance.status !== 'running' && instance.status !== 'starting')) return;
        instance.health = health;
        appendLog(
          instance,
          'system',
          health.state === 'healthy'
            ? `✅ [DevServer] 启动后健康校验通过: ${health.message}`
            : `🚨 [DevServer] 启动后健康校验异常: ${health.message}${health.errorSnippet ? ` — ${health.errorSnippet}` : ''}`
        );
        notifyStatus(instance);
      });
    };

    const child = spawn(command, [], {
      cwd: instance.workingDir,
      shell: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FORCE_COLOR: '1',
      },
    });

    instance.child = child;
    instance.pid = child.pid;

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      appendLog(instance, 'stdout', text);

      if (!instance.port) {
        const detected = extractPort(text);
        if (detected) triggerHealthCheck(detected);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderrCombined += text;
      appendLog(instance, 'stderr', text);

      if (!instance.port) {
        const detected = extractPort(text);
        if (detected) triggerHealthCheck(detected);
      }
    });

    child.on('error', (err: Error) => {
      instance.status = 'crashed';
      instance.stoppedAt = new Date().toISOString();
      instance.health = { state: 'unhealthy', message: `进程错误: ${err.message}` };
      appendLog(instance, 'system', `❌ [DevServer] 进程发生错误: ${err.message}`);
      notifyStatus(instance);
    });

    child.on('exit', (code: number | null, signal: string | null) => {
      if (instance.startingTimeout) {
        clearTimeout(instance.startingTimeout);
        instance.startingTimeout = undefined;
      }
      if (instance.child !== child) return; // superseded by retry
      instance.child = undefined;
      instance.pid = undefined;
      instance.exitCode = code;
      instance.stoppedAt = new Date().toISOString();

      // Reactive EADDRINUSE recovery: if an unknown port was occupied, release it and retry once
      const addrInUseMatch = !retriedAfterEaddrinuse && code !== 0 && instance.status !== 'stopping'
        ? stderrCombined.match(/EADDRINUSE[^0-9]*?(?::|port\s+)(\d{2,5})/i)
        : null;
      if (addrInUseMatch) {
        retriedAfterEaddrinuse = true;
        const conflictPort = parseInt(addrInUseMatch[1], 10);
        appendLog(instance, 'system', `🔁 [DevServer] 捕获端口冲突 (EADDRINUSE :${conflictPort})，尝试清理旧进程后自动重试一次...`);
        instance.status = 'starting';
        instance.port = undefined;
        notifyStatus(instance);
        void releasePortIfOccupied(conflictPort, instance).then((killed) => {
          if (killed.length > 0) {
            instance.cleanedStalePids = [...(instance.cleanedStalePids || []), ...killed];
            spawnAndWatch();
          } else {
            instance.status = 'crashed';
            instance.health = { state: 'unhealthy', message: `端口 :${conflictPort} 被占用且无法自动释放` };
            notifyStatus(instance);
          }
        });
        return;
      }

      if (instance.status === 'stopping') {
        instance.status = 'stopped';
        instance.health = undefined;
        appendLog(instance, 'system', `⏹ [DevServer] 服务已主动停止`);
      } else if (code === 0) {
        instance.status = 'stopped';
        instance.health = undefined;
        appendLog(instance, 'system', `⏹ [DevServer] 服务进程已正常退出 (code: 0)`);
      } else {
        instance.status = 'crashed';
        instance.health = {
          state: 'unhealthy',
          message: `服务异常退出 (code: ${code}, signal: ${signal || 'none'})`,
          errorSnippet: stderrCombined.trim().slice(-240) || undefined,
        };
        appendLog(instance, 'system', `⚠️ [DevServer] 服务进程异常退出 (code: ${code}, signal: ${signal || 'none'})`);
      }
      notifyStatus(instance);
    });

    // If after 1.5s the process has not crashed, promote from starting -> running
    // (and if expectedPort is known, kick off health probe even if app didn't log its URL)
    instance.startingTimeout = setTimeout(() => {
      if (instance.status === 'starting' && instance.child === child) {
        instance.status = 'running';
        if (!instance.port && expectedPort) {
          triggerHealthCheck(expectedPort);
        } else {
          notifyStatus(instance);
        }
      }
    }, 1500);
  };

  try {
    spawnAndWatch();

    // Wait briefly (up to 1.8s) so the start API response already includes detected
    // port, URL, and initial HTTP health verification when the server boots fast.
    const waitDeadline = Date.now() + 1800;
    while (Date.now() < waitDeadline) {
      if (instance.status === 'crashed' || instance.status === 'stopped') break;
      if (instance.port && instance.health && instance.health.state !== 'pending') break;
      await new Promise(r => setTimeout(r, 100));
    }

    return toPublicStatus(instance);
  } catch (err: any) {
    instance.status = 'crashed';
    instance.stoppedAt = new Date().toISOString();
    instance.health = { state: 'unhealthy', message: `启动失败: ${err?.message || err}` };
    appendLog(instance, 'system', `❌ [DevServer] 启动失败: ${err?.message || err}`);
    notifyStatus(instance);
    return toPublicStatus(instance);
  }
}

/**
 * Stop a running dev server process
 */
export async function stopDevServer(boardId: string): Promise<DevServerStatus> {
  const instance = instances.get(boardId);
  if (!instance || !instance.child || instance.status === 'stopped') {
    if (instance) instance.status = 'stopped';
    return instance ? toPublicStatus(instance) : {
      boardId,
      workingDir: process.cwd(),
      command: 'npm run dev',
      status: 'stopped',
      logCount: 0,
    };
  }

  instance.status = 'stopping';
  appendLog(instance, 'system', `⏹ [DevServer] 正在停止服务 (PID: ${instance.pid})...`);
  notifyStatus(instance);

  const child = instance.child;
  const pid = instance.pid;

  if (pid) {
    try {
      if (process.platform !== 'win32') {
        // Kill whole process group
        process.kill(-pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
  }

  // Force kill if not exited after 2.5s
  await new Promise<void>((resolve) => {
    let done = false;
    const checkTimer = setInterval(() => {
      if (!instance.child) {
        clearInterval(checkTimer);
        clearTimeout(forceTimer);
        if (!done) { done = true; resolve(); }
      }
    }, 100);

    const forceTimer = setTimeout(() => {
      clearInterval(checkTimer);
      if (instance.child && instance.pid) {
        try {
          if (process.platform !== 'win32') {
            process.kill(-instance.pid, 'SIGKILL');
          } else {
            instance.child.kill('SIGKILL');
          }
        } catch {}
      }
      if (!done) { done = true; resolve(); }
    }, 2500);
  });

  instance.status = 'stopped';
  instance.child = undefined;
  instance.pid = undefined;
  instance.stoppedAt = new Date().toISOString();
  notifyStatus(instance);

  return toPublicStatus(instance);
}

/**
 * Restart a dev server
 */
export async function restartDevServer(
  boardId: string,
  workingDir: string,
  command?: string
): Promise<DevServerStatus> {
  await stopDevServer(boardId);
  return startDevServer(boardId, workingDir, command);
}

/**
 * Get current server status
 */
export function getDevServerStatus(boardId: string, workingDir?: string): DevServerStatus {
  const instance = getOrCreateInstance(boardId, workingDir || process.cwd());
  return toPublicStatus(instance);
}

/**
 * Get server logs with optional sinceId pagination
 */
export function getDevServerLogs(boardId: string, sinceId?: number): DevServerLogItem[] {
  const instance = instances.get(boardId);
  if (!instance) return [];
  if (sinceId !== undefined && sinceId > 0) {
    return instance.logs.filter(l => l.id > sinceId);
  }
  return instance.logs;
}

/**
 * Clear server logs
 */
export function clearDevServerLogs(boardId: string): void {
  const instance = instances.get(boardId);
  if (instance) {
    instance.logs = [];
    appendLog(instance, 'system', `🧹 [DevServer] 日志已清空`);
  }
}

/**
 * Subscribe to new log lines for live streaming
 */
export function subscribeDevServerLogs(
  boardId: string,
  workingDir: string,
  listener: (item: DevServerLogItem) => void
): () => void {
  const instance = getOrCreateInstance(boardId, workingDir);
  instance.listeners.add(listener);
  return () => {
    instance.listeners.delete(listener);
  };
}

export interface LiveSmokeCheckResult {
  skipped: boolean;
  passed: boolean;
  reason?: string;
  port?: number;
  url?: string;
  httpStatus?: number;
  latencyMs?: number;
  cleanedStalePids?: number[];
  checkedEndpoints?: Array<{ path: string; status: number | null; ok: boolean; error?: string }>;
  summary: string;
  errorDetail?: string;
}

/**
 * Pure deterministic detector: is `workingDir` a runnable Web/API service
 * (Node/Express/Vite/Next/etc.) suitable for live dev-server smoke verification?
 */
export function isWebOrApiServiceDir(workingDir?: string | null): boolean {
  if (!workingDir) return false;
  const resolved = path.resolve(workingDir);
  if (!fs.existsSync(resolved)) return false;

  const pkgPath = path.join(resolved, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    const hasStartScript = Boolean(scripts.dev || scripts.start || scripts.serve);
    if (!hasStartScript) return false;

    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const webDeps = ['express', 'fastify', 'koa', 'hono', 'next', 'vite', 'nuxt', 'astro', '@nestjs/core', 'react', 'vue'];
    if (webDeps.some(d => d in deps)) return true;

    const defaultCmd = scripts.dev ? 'npm run dev' : scripts.start ? 'npm run start' : 'npm run serve';
    return detectExpectedPort(resolved, defaultCmd) !== null;
  } catch {
    return false;
  }
}

/**
 * Extract safe read-only GET API paths from acceptance criteria text
 * (excludes admin/auth-only endpoints and parameterized paths with `:id`).
 */
function extractSafeGetSmokePaths(acceptanceCriteria?: string[]): string[] {
  if (!Array.isArray(acceptanceCriteria) || acceptanceCriteria.length === 0) return [];
  const found = new Set<string>();
  for (const line of acceptanceCriteria) {
    const matches = String(line || '').matchAll(/\/api\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*/g);
    for (const m of matches) {
      const p = m[0];
      if (/^\/api\/(admin|auth|login|logout|register)/i.test(p)) continue;
      if (p.length > 60) continue;
      found.add(p);
      if (found.size >= 3) return Array.from(found);
    }
  }
  return Array.from(found);
}

/**
 * Settlement-time live smoke check:
 *  1. Restarts the board's Dev Server (automatically releasing any stale port occupant),
 *  2. Verifies HTTP GET / returns healthy (non-5xx, no JSON error),
 *  3. Probes safe read-only GET /api/* paths mentioned in acceptance criteria to catch
 *     real-DB migration/runtime 500s before the card enters human review,
 *  4. Leaves the fresh server running so Preview always shows the latest build.
 */
export async function runLiveDevServerSmokeCheck(
  boardId: string,
  workingDir: string,
  opts?: { acceptanceCriteria?: string[]; command?: string }
): Promise<LiveSmokeCheckResult> {
  if (!isWebOrApiServiceDir(workingDir)) {
    return {
      skipped: true,
      passed: true,
      reason: '非 Web/API 服务目录',
      summary: '非 Web/API 服务项目，跳过真机重启冒烟校验',
    };
  }

  let status = await restartDevServer(boardId, workingDir, opts?.command);

  // Wait up to 3.5s for port + health check to settle if still starting/pending
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    status = getDevServerStatus(boardId, workingDir);
    if (status.status === 'crashed' || status.status === 'stopped') break;
    if (status.port && status.health && status.health.state !== 'pending') break;
    await new Promise(r => setTimeout(r, 150));
  }

  status = getDevServerStatus(boardId, workingDir);

  if (status.status === 'crashed' || status.status === 'stopped') {
    const detail = status.health?.errorSnippet || status.health?.message || `进程退出码 ${status.exitCode ?? 'unknown'}`;
    return {
      skipped: false,
      passed: false,
      port: status.port,
      url: status.url,
      cleanedStalePids: status.cleanedStalePids,
      summary: `真机启动失败：服务异常退出（${detail}）`,
      errorDetail: detail,
    };
  }

  if (!status.port) {
    return {
      skipped: false,
      passed: false,
      cleanedStalePids: status.cleanedStalePids,
      summary: '真机启动超时：未检测到服务监听端口',
      errorDetail: '服务进程已启动但未监听预期端口',
    };
  }

  if (status.health?.state === 'pending') {
    status = await checkDevServerHealth(boardId);
  }

  const checkedEndpoints: Array<{ path: string; status: number | null; ok: boolean; error?: string }> = [
    {
      path: '/',
      status: status.health?.httpStatus ?? null,
      ok: status.health?.state === 'healthy',
      ...(status.health?.errorSnippet ? { error: status.health.errorSnippet } : {}),
    },
  ];

  if (status.health?.state !== 'healthy') {
    return {
      skipped: false,
      passed: false,
      port: status.port,
      url: status.url,
      httpStatus: status.health?.httpStatus,
      latencyMs: status.health?.latencyMs,
      cleanedStalePids: status.cleanedStalePids,
      checkedEndpoints,
      summary: `真机冒烟校验失败：${status.health?.message || 'GET / 响应异常'}`,
      errorDetail: status.health?.errorSnippet || status.health?.message,
    };
  }

  // Probe safe read-only GET /api/* paths mentioned in acceptance criteria
  const extraPaths = extractSafeGetSmokePaths(opts?.acceptanceCriteria);
  for (const apiPath of extraPaths) {
    try {
      const resp = await fetch(`http://127.0.0.1:${status.port}${apiPath}`, {
        method: 'GET',
        signal: AbortSignal.timeout(2000),
      });
      const text = await resp.text().catch(() => '');
      let jsonErr: string | null = null;
      if (text.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(text);
          if (parsed && parsed.ok === false && /服务器内部错误|internal server error|SQLITE_ERROR/i.test(String(parsed.error || ''))) {
            jsonErr = String(parsed.error);
          }
        } catch {}
      }
      const isServerCrash = resp.status >= 500 || Boolean(jsonErr);
      checkedEndpoints.push({
        path: apiPath,
        status: resp.status,
        ok: !isServerCrash,
        ...(isServerCrash ? { error: jsonErr || text.slice(0, 150) } : {}),
      });
    } catch (e: any) {
      checkedEndpoints.push({
        path: apiPath,
        status: null,
        ok: false,
        error: String(e?.message || e).slice(0, 120),
      });
    }
  }

  const failedEndpoint = checkedEndpoints.find(e => !e.ok);
  if (failedEndpoint) {
    const detail = `GET ${failedEndpoint.path} 返回 ${failedEndpoint.status ?? '连接失败'}${failedEndpoint.error ? `: ${failedEndpoint.error}` : ''}`;
    return {
      skipped: false,
      passed: false,
      port: status.port,
      url: status.url,
      httpStatus: failedEndpoint.status ?? undefined,
      latencyMs: status.health?.latencyMs,
      cleanedStalePids: status.cleanedStalePids,
      checkedEndpoints,
      summary: `真机 API 冒烟校验失败：${detail}`,
      errorDetail: detail,
    };
  }

  const cleanedNote = status.cleanedStalePids?.length
    ? `（已自动清理占口旧进程 PID ${status.cleanedStalePids.join(', ')}）`
    : '';
  return {
    skipped: false,
    passed: true,
    port: status.port,
    url: status.url,
    httpStatus: status.health?.httpStatus,
    latencyMs: status.health?.latencyMs,
    cleanedStalePids: status.cleanedStalePids,
    checkedEndpoints,
    summary: `真机重启与冒烟校验通过：${status.url} (${status.health?.message})，共校验 ${checkedEndpoints.length} 个端点${cleanedNote}`,
  };
}

/**
 * Stop all running dev servers across all boards (for graceful server shutdown).
 */
export async function stopAllDevServers(): Promise<void> {
  const ids = Array.from(instances.keys());
  await Promise.all(ids.map(id => stopDevServer(id).catch(() => {})));
}
