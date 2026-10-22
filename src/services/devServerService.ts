import { spawn, type ChildProcess } from 'child_process';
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
}

interface ServerInstance {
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
  logs: DevServerLogItem[];
  nextLogId: number;
  child?: ChildProcess;
  listeners: Set<(item: DevServerLogItem) => void>;
  statusListeners: Set<(status: DevServerStatus) => void>;
  startingTimeout?: NodeJS.Timeout;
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
  };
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

  // If already running, return current status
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

  appendLog(instance, 'system', `🚀 [DevServer] 正在启动服务: ${command} (工作目录: ${instance.workingDir})`);
  notifyStatus(instance);

  try {
    // Spawn detached shell so child processes and their trees can be terminated cleanly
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
        if (detected) {
          instance.port = detected;
          instance.url = `http://localhost:${detected}`;
          instance.status = 'running';
          appendLog(instance, 'system', `🌐 [DevServer] 探测到服务已在端口 :${detected} 就绪: ${instance.url}`);
          notifyStatus(instance);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      appendLog(instance, 'stderr', text);

      if (!instance.port) {
        const detected = extractPort(text);
        if (detected) {
          instance.port = detected;
          instance.url = `http://localhost:${detected}`;
          instance.status = 'running';
          notifyStatus(instance);
        }
      }
    });

    child.on('error', (err: Error) => {
      instance.status = 'crashed';
      instance.stoppedAt = new Date().toISOString();
      appendLog(instance, 'system', `❌ [DevServer] 进程发生错误: ${err.message}`);
      notifyStatus(instance);
    });

    child.on('exit', (code: number | null, signal: string | null) => {
      if (instance.startingTimeout) {
        clearTimeout(instance.startingTimeout);
        instance.startingTimeout = undefined;
      }
      instance.child = undefined;
      instance.pid = undefined;
      instance.exitCode = code;
      instance.stoppedAt = new Date().toISOString();

      if (instance.status === 'stopping') {
        instance.status = 'stopped';
        appendLog(instance, 'system', `⏹ [DevServer] 服务已主动停止`);
      } else if (code === 0) {
        instance.status = 'stopped';
        appendLog(instance, 'system', `⏹ [DevServer] 服务进程已正常退出 (code: 0)`);
      } else {
        instance.status = 'crashed';
        appendLog(instance, 'system', `⚠️ [DevServer] 服务进程异常退出 (code: ${code}, signal: ${signal || 'none'})`);
      }
      notifyStatus(instance);
    });

    // If after 1.5s the process has not crashed, promote from starting -> running
    instance.startingTimeout = setTimeout(() => {
      if (instance.status === 'starting' && instance.child) {
        instance.status = 'running';
        notifyStatus(instance);
      }
    }, 1500);

    return toPublicStatus(instance);
  } catch (err: any) {
    instance.status = 'crashed';
    instance.stoppedAt = new Date().toISOString();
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

/**
 * Stop all running dev servers across all boards (for graceful server shutdown).
 */
export async function stopAllDevServers(): Promise<void> {
  const ids = Array.from(instances.keys());
  await Promise.all(ids.map(id => stopDevServer(id).catch(() => {})));
}
