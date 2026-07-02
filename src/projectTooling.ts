/**
 * git & verification tooling for the claude-real agent delivery loop.
 * All functions spawn `git`/shell as child processes in `workingDir`.
 * No external git libraries — relies on git >= 2.28 installed on PATH.
 */

import { spawn } from 'child_process';
import { Type } from '@google/genai';
import { AgentRun } from './types';
import { callUnifiedLlm } from './agentRunner';

const DEFAULT_GITIGNORE = `node_modules/
dist/
build/
.env
.env.*
*.log
.DS_Store
coverage/
__pycache__/
*.pyc
.next/
.cache/
`;

/**
 * Ensure `workingDir` is a git repository.
 * - If already inside a work-tree → no-op.
 * - Otherwise → `git init` + write .gitignore + initial commit.
 *
 * NEVER runs against the server project dir (cwd) — only against user-supplied paths.
 */
export async function ensureGitRepo(workingDir?: string): Promise<{
  initialized: boolean;
  initialCommit: string | null;
  reason?: string;
}> {
  if (!workingDir || !workingDir.startsWith('/') || workingDir === process.cwd()) {
    return { initialized: false, initialCommit: null, reason: 'skipped (server cwd or invalid path)' };
  }

  try {
    const inside = await spawnGit(workingDir, ['rev-parse', '--is-inside-work-tree']);
    if (inside.trim() === 'true') {
      return { initialized: false, initialCommit: null, reason: 'already a git repository' };
    }
  } catch { /* not a repo — proceed */ }

  try {
    await spawnGit(workingDir, ['init']);
    // Write .gitignore
    await spawnShell(workingDir, `cat > .gitignore << 'GITINITEOF'\n${DEFAULT_GITIGNORE}GITINITEOF`);
    await spawnGit(workingDir, ['add', '-A']);
    const out = await spawnGit(workingDir, [
      '-c', 'user.name=Agent Orchestrator',
      '-c', 'user.email=agent@local',
      'commit', '-m', 'chore: initial state'
    ]);
    const shaMatch = out.match(/\[master \(root-commit\) ([a-f0-9]+)\]/) || out.match(/\[master [a-f0-9]+\]/) || out.match(/\[main.*?([a-f0-9]+)\]/);
    return { initialized: true, initialCommit: shaMatch ? shaMatch[1] : 'unknown', reason: out.slice(0, 200) };
  } catch (e: any) {
    return { initialized: true, initialCommit: null, reason: `git init failed: ${e?.message || e}` };
  }
}

/**
 * Commit all pending changes in workingDir. Returns the number of changed files
 * and the commit SHA (if any commit was made).
 */
export async function commitRunChanges(
  workingDir: string,
  runId: string,
  message: string
): Promise<{ committed: boolean; filesChanged: number; sha?: string }> {
  try {
    // Stage everything
    await spawnGit(workingDir, ['add', '-A']);
    // Check if there's anything staged
    const staged = await spawnGit(workingDir, ['diff', '--cached', '--name-only']);
    if (!staged.trim()) {
      return { committed: false, filesChanged: 0 };
    }
    const fileCount = staged.trim().split('\n').length;

    const out = await spawnGit(workingDir, [
      '-c', 'user.name=Agent Orchestrator',
      '-c', 'user.email=agent@local',
      'commit', '-m', `feat(agent): run ${runId} - ${message.slice(0, 80)}`
    ]);
    const shaMatch = out.match(/\[[a-zA-Z0-9_-]+ ([a-f0-9]+)\]/);
    return { committed: true, filesChanged: fileCount, sha: shaMatch ? shaMatch[1] : 'unknown' };
  } catch (e: any) {
    return { committed: false, filesChanged: 0, sha: undefined };
  }
}

/**
 * Ask the AGENT (agnes) what commands should be used to verify the run's output.
 * Detects build systems in workingDir and returns a command list.
 */
export async function generateVerificationCommand(run: AgentRun): Promise<{
  hasVerification: boolean;
  commands: string[];
  reason: string;
}> {
  const { getSetting } = await import('./db/sqlite');
  const reviewerModel = getSetting('selectedModel', 'agnes-2.0-flash');
  const workingDir = run.workingDir || process.cwd();

  // Quick file probes to give the reviewer context
  const probes: string[] = [];
  try { const d = (await spawnShellReturn(workingDir, 'ls -1 package.json 2>/dev/null && echo "__has_pnpm__" && ls -1 pnpm-lock.yaml 2>/dev/null')).trim(); if (d) probes.push(d); } catch {}
  try { const d = (await spawnShellReturn(workingDir, 'ls -1 pom.xml 2>/dev/null')).trim(); if (d) probes.push('pom.xml detected'); } catch {}
  try { const d = (await spawnShellReturn(workingDir, 'ls -1 Makefile 2>/dev/null')).trim(); if (d) probes.push('Makefile detected'); } catch {}
  try { const d = (await spawnShellReturn(workingDir, 'ls -1 *.go 2>/dev/null && ls -1 go.mod 2>/dev/null')).trim(); if (d) probes.push('go files detected'); } catch {}
  try { const d = (await spawnShellReturn(workingDir, 'ls -1 Cargo.toml 2>/dev/null')).trim(); if (d) probes.push('Cargo.toml detected'); } catch {}
  try { const d = (await spawnShellReturn(workingDir, 'ls -1 *.rs 2>/dev/null')).trim(); if (d) probes.push('rust files detected'); } catch {}

  const sysPrompt = `你是 AGENT 的「验证方案生成器」。一个 Claude Code 子进程在指定工作目录里完成了开发目标。
你的任务是分析目标 + 目录里的构建体系，给出最多 3 条 shell 命令（用 && 串联）验证产出是否正确。
- 若有构建脚本（package.json/pom.xml/Makefile等）则优先用对应工具验证（install + test/build）。
- 若无构建体系，但有可解释的产出（html/js/py 等），可以执行简单的合理性检查：比如 node -e "..." / python -c "..." 或 curl 本机端口。
- 若既无构建体系又无法自动验证，设 hasVerification=false。
- 安全：不能执行 rm -rf、curl 外网、su/sudo、写入敏感路径等破坏性操作。`;

  const userPrompt = `目标：${run.targetGoal}
工作目录：${workingDir}
检测到：${probes.join('; ') || '(无构建体系)'}
最大允许验证时间：3 分钟
请输出 JSON：{hasVerification, commands[], reason}。若 hasVerification=false，commands 应为空数组。`;

  try {
    const raw = await callUnifiedLlm({
      systemInstruction: sysPrompt,
      prompt: userPrompt,
      model: reviewerModel,
      schema: {
        type: Type.OBJECT,
        properties: {
          hasVerification: { type: Type.BOOLEAN },
          commands: { type: Type.ARRAY, items: { type: Type.STRING } },
          reason: { type: Type.STRING }
        },
        required: ['hasVerification', 'commands', 'reason']
      }
    });
    const parsed = JSON.parse(raw || '{}');
    return {
      hasVerification: !!parsed.hasVerification,
      commands: Array.isArray(parsed.commands) ? parsed.commands : [],
      reason: String(parsed.reason || '')
    };
  } catch (e: any) {
    return { hasVerification: false, commands: [], reason: `验证方案生成失败: ${e?.message || e}` };
  }
}

/**
 * Run a chain of verification commands (joined with &&) in workingDir.
 * 5-minute timeout; captures stdout+stderr regardless of exit code.
 */
export async function runVerification(
  workingDir: string,
  commands: string[]
): Promise<{ passed: boolean; output: string; exitCode: number }> {
  if (!commands.length) {
    return { passed: true, output: '(no verification commands)', exitCode: 0 };
  }
  const script = commands.join(' && ');
  const fullCmd = `cd ${escapeShellArg(workingDir)} && ${script}`;

  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', fullCmd], {
      env: { ...process.env, PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      const output = `[TIMEOUT] 验证超时（5分钟）\n---stdout---\n${stdout.slice(0, 2000)}\n---stderr---\n${stderr.slice(0, 2000)}`;
      resolve({ passed: false, output, exitCode: -1 });
    }, 300_000);

    child.on('exit', (code) => {
      clearTimeout(timer);
      const output = `---stdout---\n${stdout.slice(0, 4000)}\n---stderr---\n${stderr.slice(0, 4000)}`;
      resolve({ passed: code === 0, output, exitCode: code ?? -1 });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ passed: false, output: `spawn error: ${err.message}`, exitCode: -2 });
    });
  });
}

/**
 * Get the commit SHA for a given run by grepping the git log for "run <runId>".
 */
export async function getRunCommitSha(workingDir: string, runId: string): Promise<string | null> {
  try {
    const out = await spawnGit(workingDir, ['log', '--all', '--oneline', '--grep', `run ${runId}`, '--format=%H', '-1']);
    const sha = out.trim();
    return sha.length === 40 ? sha : null;
  } catch {
    return null;
  }
}

/**
 * Get the unified diff for a given commit SHA.
 */
export async function getCommitDiff(workingDir: string, sha: string): Promise<string> {
  try {
    const out = await spawnGit(workingDir, ['show', sha, '--format=fuller', '--unified=5']);
    return out.slice(0, 50_000).trim() || '(empty diff)';
  } catch (e: any) {
    return `获取 diff 失败: ${e?.message || e}`;
  }
}

/**
 * Get recent commits (reversed chronological).
 */
export async function getRecentCommits(workingDir: string, limit = 10): Promise<Array<{ sha: string; author: string; date: string; subject: string }>> {
  try {
    const out = await spawnGit(workingDir, ['log', `-${limit}`, '--format=%H|%an|%ai|%s']);
    return out.trim().split('\n').filter(Boolean).map(line => {
      const [sha, author, date, ...rest] = line.split('|');
      return { sha, author, date, subject: rest.join('|') || '' };
    });
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function spawnGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('exit', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.slice(0, 500) || `git exited ${code}`));
    });
    child.on('error', reject);
  });
}

function spawnShell(cwd: string, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-c', script], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('exit', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.slice(0, 500) || `shell exited ${code}`));
    });
    child.on('error', reject);
  });
}

function spawnShellReturn(cwd: string, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-c', script], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('exit', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.slice(0, 500) || `shell exited ${code}`));
    });
    child.on('error', reject);
  });
}

function escapeShellArg(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

// Re-export types consumed by the caller
export type { AgentRun } from './types';