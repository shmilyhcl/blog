/**
 * git & verification tooling for the claude-real agent delivery loop.
 * All functions spawn `git`/shell as child processes in `workingDir`.
 * No external git libraries — relies on git >= 2.28 installed on PATH.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { Type } from '@google/genai';
import { AgentRun } from './types';
import { callUnifiedLlm } from './agentRunner';
import { isSafeVerifyCommand } from './safetyRules';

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
    const rawCommands: string[] = Array.isArray(parsed.commands) ? parsed.commands : [];
    const safeCommands = rawCommands.filter(c => typeof c === 'string' && isSafeVerifyCommand(c.trim()));
    if (rawCommands.length > 0 && safeCommands.length === 0) {
      return {
        hasVerification: false,
        commands: [],
        reason: `LLM 生成的验证命令未通过安全白名单校验 (已拦截: ${rawCommands.join('; ')})`
      };
    }
    return {
      hasVerification: !!parsed.hasVerification && safeCommands.length > 0,
      commands: safeCommands,
      reason: String(parsed.reason || '')
    };
  } catch (e: any) {
    return { hasVerification: false, commands: [], reason: `验证方案生成失败: ${e?.message || e}` };
  }
}

/**
 * Run a chain of verification commands (joined with &&) in workingDir.
 * 5-minute timeout; captures stdout+stderr regardless of exit code.
 * Strips secrets from child environment and enforces safe-command whitelist.
 */
export async function runVerification(
  workingDir: string,
  commands: string[]
): Promise<{ passed: boolean; output: string; exitCode: number }> {
  const safeCommands = commands.filter(c => typeof c === 'string' && isSafeVerifyCommand(c.trim()));
  if (!safeCommands.length) {
    if (commands.length > 0) {
      return {
        passed: false,
        output: `[SECURITY] 所有验证命令均未通过安全白名单校验，拒绝执行: ${commands.join('; ')}`,
        exitCode: -1
      };
    }
    return { passed: true, output: '(no verification commands)', exitCode: 0 };
  }
  const script = safeCommands.join(' && ');
  const fullCmd = `cd ${escapeShellArg(workingDir)} && ${script}`;

  // Strip sensitive API keys/secrets from child process environment
  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME,
    USER: process.env.USER,
    LANG: process.env.LANG || 'en_US.UTF-8',
    NODE_ENV: process.env.NODE_ENV || 'test',
    CI: '1',
    FORCE_COLOR: '0',
  };
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/API_KEY|APIKEY|_TOKEN|_SECRET|_PASSWORD|PRIVATE_KEY/i.test(k)) continue;
    safeEnv[k] = v;
  }

  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', fullCmd], {
      env: safeEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let isExited = false;
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      const killTimer = setTimeout(() => {
        if (!isExited) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, 5000);
      killTimer.unref?.();
      const output = `[TIMEOUT] 验证超时（5分钟）\n---stdout---\n${stdout.slice(0, 2000)}\n---stderr---\n${stderr.slice(0, 2000)}`;
      resolve({ passed: false, output, exitCode: -1 });
    }, 300_000);

    child.on('exit', (code) => {
      isExited = true;
      clearTimeout(timer);
      const output = `---stdout---\n${stdout.slice(0, 4000)}\n---stderr---\n${stderr.slice(0, 4000)}`;
      resolve({ passed: code === 0, output, exitCode: code ?? -1 });
    });

    child.on('error', (err) => {
      isExited = true;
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

/**
 * Get current git branch name in workingDir.
 */
export async function getCurrentBranch(workingDir: string): Promise<string> {
  try {
    const out = await spawnGit(workingDir, ['branch', '--show-current']);
    const trimmed = out.trim();
    if (trimmed) return trimmed;
    const rev = await spawnGit(workingDir, ['rev-parse', '--short', 'HEAD']);
    return rev.trim() || 'HEAD';
  } catch {
    return 'unknown';
  }
}

/**
 * Switch to an existing branch or create a new branch.
 */
export async function switchOrCreateBranch(
  workingDir: string,
  branchName: string
): Promise<{ branch: string; created: boolean; error?: string }> {
  const clean = branchName.trim().replace(/\s+/g, '-').replace(/[^a-zA-Z0-9_\-\/.]/g, '');
  if (!clean) {
    return { branch: '', created: false, error: '分支名称不合法' };
  }
  try {
    const list = await spawnGit(workingDir, ['branch', '--list', clean]);
    const exists = list.split('\n').some(b => b.replace(/^\*/, '').trim() === clean);
    if (exists) {
      await spawnGit(workingDir, ['checkout', clean]);
      return { branch: clean, created: false };
    } else {
      await spawnGit(workingDir, ['checkout', '-b', clean]);
      return { branch: clean, created: true };
    }
  } catch (e: any) {
    return { branch: clean, created: false, error: e?.message || String(e) };
  }
}

/**
 * Get unified git diff for a card in workingDir.
 * Checks specific commit if sha provided; otherwise checks working tree changes or latest HEAD commit.
 */
export async function getCardGitDiff(
  workingDir: string,
  sha?: string
): Promise<{
  diff: string;
  branch: string;
  filesChanged: string[];
  statusSummary: string;
}> {
  const branch = await getCurrentBranch(workingDir);
  let filesChanged: string[] = [];
  let statusSummary = '';

  try {
    const statusOut = await spawnGit(workingDir, ['status', '--porcelain']);
    const statusLines = statusOut.trim().split('\n').filter(Boolean);
    if (statusLines.length > 0) {
      statusSummary = `${statusLines.length} 个文件有未提交变更`;
      filesChanged = statusLines.map(l => l.slice(3).trim());
    }
  } catch { /* best effort */ }

  if (sha) {
    try {
      const diff = await getCommitDiff(workingDir, sha);
      const filesOut = await spawnGit(workingDir, ['show', '--name-only', '--format=', sha]);
      const files = filesOut.trim().split('\n').filter(Boolean);
      return {
        diff,
        branch,
        filesChanged: files.length ? files : filesChanged,
        statusSummary: `Commit ${sha.slice(0, 8)}`,
      };
    } catch { /* fallback to working tree */ }
  }

  // If no sha and there are uncommitted changes (tracked or untracked), return them
  if (filesChanged.length > 0) {
    let diff = '';
    try {
      const uncommitted = await spawnGit(workingDir, ['diff', 'HEAD', '--unified=5']);
      diff = uncommitted.trim();
    } catch { /* best effort */ }
    if (!diff) {
      diff = `(发现 ${filesChanged.length} 个未提交变更或新创建文件: ${filesChanged.join(', ')})`;
    }
    return {
      diff: diff.slice(0, 50_000),
      branch,
      filesChanged,
      statusSummary: statusSummary || `${filesChanged.length} 个文件有未提交变更`,
    };
  }

  // Fallback to latest commit diff
  try {
    const headDiff = await spawnGit(workingDir, ['show', 'HEAD', '--format=fuller', '--unified=5']);
    const headFiles = await spawnGit(workingDir, ['show', '--name-only', '--format=', 'HEAD']);
    const files = headFiles.trim().split('\n').filter(Boolean);
    return {
      diff: headDiff.slice(0, 50_000).trim() || '(暂无代码差异)',
      branch,
      filesChanged: files,
      statusSummary: 'HEAD 提交记录',
    };
  } catch (e: any) {
    return {
      diff: `获取 Diff 失败: ${e?.message || e}`,
      branch,
      filesChanged: [],
      statusSummary: '获取失败',
    };
  }
}

/**
 * Commit all current changes in workingDir and optionally push to remote origin.
 */
export async function gitCommitAndPush(
  workingDir: string,
  message: string,
  push: boolean = false
): Promise<{
  success: boolean;
  sha?: string;
  branch?: string;
  pushed?: boolean;
  filesCommitted?: number;
  output?: string;
  error?: string;
}> {
  const cleanMsg = (message || '').trim();
  if (!cleanMsg) {
    return { success: false, error: 'Commit message 不能为空' };
  }

  try {
    const branch = await getCurrentBranch(workingDir);
    await spawnGit(workingDir, ['add', '-A']);

    const staged = await spawnGit(workingDir, ['diff', '--cached', '--name-only']);
    const files = staged.trim().split('\n').filter(Boolean);
    if (files.length === 0) {
      return { success: false, error: '工作区暂无任何待提交修改' };
    }

    const commitOut = await spawnGit(workingDir, [
      '-c', 'user.name=Developer',
      '-c', 'user.email=dev@local',
      'commit', '-m', cleanMsg
    ]);

    const shaMatch = commitOut.match(/\[[a-zA-Z0-9_\-./]+ ([a-f0-9]+)\]/);
    const sha = shaMatch ? shaMatch[1] : (await spawnGit(workingDir, ['rev-parse', '--short', 'HEAD'])).trim();

    let pushed = false;
    let pushOut = '';

    if (push) {
      try {
        pushOut = await spawnGit(workingDir, ['push', '-u', 'origin', branch]);
        pushed = true;
      } catch (pushErr: any) {
        try {
          pushOut = await spawnGit(workingDir, ['push']);
          pushed = true;
        } catch {
          return {
            success: true,
            sha,
            branch,
            pushed: false,
            filesCommitted: files.length,
            output: `${commitOut}\n[提示] 代码已在本地完成 Commit，但 Push 远端失败: ${pushErr.message || pushErr}`,
          };
        }
      }
    }

    return {
      success: true,
      sha,
      branch,
      pushed,
      filesCommitted: files.length,
      output: `${commitOut}${pushed ? `\n${pushOut || 'Push 成功'}` : ''}`,
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Git 提交失败: ${err?.message || err}`,
    };
  }
}

/**
 * Launch an editor (VS Code, Cursor, or system default) for a given directory.
 */
export async function openInEditor(
  workingDir: string,
  editor: 'vscode' | 'cursor' | 'system' = 'vscode'
): Promise<{ success: boolean; message: string }> {
  try {
    if (process.platform === 'darwin') {
      if (editor === 'vscode') {
        await spawnShell(process.cwd(), `(which code >/dev/null 2>&1 && code ${escapeShellArg(workingDir)}) || open -a "Visual Studio Code" ${escapeShellArg(workingDir)} || open ${escapeShellArg(workingDir)}`);
      } else if (editor === 'cursor') {
        await spawnShell(process.cwd(), `(which cursor >/dev/null 2>&1 && cursor ${escapeShellArg(workingDir)}) || open -a "Cursor" ${escapeShellArg(workingDir)} || open ${escapeShellArg(workingDir)}`);
      } else {
        await spawnShell(process.cwd(), `open ${escapeShellArg(workingDir)}`);
      }
    } else {
      const bin = editor === 'cursor' ? 'cursor' : 'code';
      await spawnShell(process.cwd(), `(${bin} ${escapeShellArg(workingDir)}) || xdg-open ${escapeShellArg(workingDir)} || true`);
    }
    return { success: true, message: `已在 ${editor} 中打开工作区` };
  } catch (e: any) {
    return { success: false, message: `唤起编辑器失败: ${e?.message || e}` };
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

// ---------------------------------------------------------------------------
// Project Structure, Documents & Git Inspection Tooling
// ---------------------------------------------------------------------------

export interface FileTreeNode {
  name: string;
  path: string;
  relativePath: string;
  isDirectory: boolean;
  size?: number;
  extension?: string;
  children?: FileTreeNode[];
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.cache',
  'coverage',
  '__pycache__',
  '.turbo',
  '.venv',
  'venv',
]);

const IGNORED_FILES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'skills-lock.json',
]);

export function getProjectFileTree(workingDir: string, currentRel = '', depth = 0, maxDepth = 4): FileTreeNode[] {
  if (depth > maxDepth) return [];
  const fullPath = currentRel ? path.join(workingDir, currentRel) : workingDir;
  if (!fs.existsSync(fullPath)) return [];

  try {
    const entries = fs.readdirSync(fullPath, { withFileTypes: true });
    const nodes: FileTreeNode[] = [];

    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.env.example' && entry.name !== '.gitignore' && entry.name !== '.agent') {
        continue;
      }
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      if (!entry.isDirectory() && IGNORED_FILES.has(entry.name)) {
        continue;
      }

      const rel = currentRel ? path.join(currentRel, entry.name) : entry.name;
      const itemFullPath = path.join(fullPath, entry.name);

      if (entry.isDirectory()) {
        const children = getProjectFileTree(workingDir, rel, depth + 1, maxDepth);
        nodes.push({
          name: entry.name,
          path: itemFullPath,
          relativePath: rel,
          isDirectory: true,
          children,
        });
      } else {
        let size = 0;
        try {
          size = fs.statSync(itemFullPath).size;
        } catch {}
        const ext = path.extname(entry.name).toLowerCase().replace(/^\./, '');
        nodes.push({
          name: entry.name,
          path: itemFullPath,
          relativePath: rel,
          isDirectory: false,
          size,
          extension: ext,
        });
      }
    }

    nodes.sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return a.name.localeCompare(b.name);
    });

    return nodes;
  } catch {
    return [];
  }
}

export interface ProjectDocument {
  name: string;
  path: string;
  relativePath: string;
  size: number;
  category: 'readme' | 'design' | 'doc' | 'spec';
}

export function getProjectDocumentList(workingDir: string): ProjectDocument[] {
  if (!fs.existsSync(workingDir)) return [];
  const docs: ProjectDocument[] = [];

  function scan(dir: string, rel: string, depth: number) {
    if (depth > 3) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        if (e.isDirectory()) {
          if (IGNORED_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.agent')) continue;
          scan(path.join(dir, e.name), rel ? path.join(rel, e.name) : e.name, depth + 1);
        } else if (e.isFile() && (e.name.endsWith('.md') || e.name.endsWith('.markdown') || e.name === 'LICENSE')) {
          const itemPath = path.join(dir, e.name);
          const itemRel = rel ? path.join(rel, e.name) : e.name;
          let category: ProjectDocument['category'] = 'doc';
          const lower = e.name.toLowerCase();
          if (lower.startsWith('readme')) category = 'readme';
          else if (itemRel.includes('.agent') || lower.includes('design') || lower.includes('spec') || lower.includes('architecture')) category = 'design';
          else if (itemRel.startsWith('doc')) category = 'doc';

          let size = 0;
          try { size = fs.statSync(itemPath).size; } catch {}
          docs.push({ name: e.name, path: itemPath, relativePath: itemRel, size, category });
        }
      }
    } catch {}
  }

  scan(workingDir, '', 0);

  const order: Record<string, number> = { readme: 0, design: 1, doc: 2, spec: 3 };
  docs.sort((a, b) => {
    const diff = (order[a.category] ?? 99) - (order[b.category] ?? 99);
    if (diff !== 0) return diff;
    return a.relativePath.localeCompare(b.relativePath);
  });

  return docs;
}

export interface ProjectRepoInfo {
  workingDir: string;
  exists: boolean;
  isGit: boolean;
  currentBranch: string;
  remoteUrl: string;
  statusSummary: string;
  uncommittedFiles: Array<{ file: string; status: 'modified' | 'untracked' | 'staged' | 'deleted' }>;
  recentCommits: Array<{ sha: string; author: string; date: string; subject: string }>;
  documents: ProjectDocument[];
}

export async function getProjectRepoInfo(workingDir: string): Promise<ProjectRepoInfo> {
  const resolved = path.resolve(workingDir || process.cwd());
  const exists = fs.existsSync(resolved);
  if (!exists) {
    return {
      workingDir: resolved,
      exists: false,
      isGit: false,
      currentBranch: '',
      remoteUrl: '',
      statusSummary: '本地路径不存在',
      uncommittedFiles: [],
      recentCommits: [],
      documents: [],
    };
  }

  let isGit = false;
  try {
    const out = await spawnGit(resolved, ['rev-parse', '--is-inside-work-tree']);
    isGit = out.trim() === 'true';
  } catch {
    isGit = false;
  }

  const documents = getProjectDocumentList(resolved);

  if (!isGit) {
    return {
      workingDir: resolved,
      exists: true,
      isGit: false,
      currentBranch: '',
      remoteUrl: '',
      statusSummary: '未初始化 Git 仓库',
      uncommittedFiles: [],
      recentCommits: [],
      documents,
    };
  }

  const currentBranch = await getCurrentBranch(resolved);
  let remoteUrl = '';
  try {
    remoteUrl = (await spawnGit(resolved, ['remote', 'get-url', 'origin'])).trim();
  } catch {}

  const uncommittedFiles: Array<{ file: string; status: 'modified' | 'untracked' | 'staged' | 'deleted' }> = [];
  let statusSummary = '工作区代码干净 (Clean)';

  try {
    const statusOut = await spawnGit(resolved, ['status', '--porcelain']);
    const lines = statusOut.split('\n').filter(Boolean);
    for (const l of lines) {
      const code = l.slice(0, 2);
      const file = l.slice(3).trim();
      let status: 'modified' | 'untracked' | 'staged' | 'deleted' = 'modified';
      if (code === '??') status = 'untracked';
      else if (code.includes('A') || code.startsWith('M ')) status = 'staged';
      else if (code.includes('D')) status = 'deleted';
      uncommittedFiles.push({ file, status });
    }
    if (uncommittedFiles.length > 0) {
      statusSummary = `${uncommittedFiles.length} 个文件有未提交变动`;
    }
  } catch {}

  const recentCommits = await getRecentCommits(resolved, 15);

  return {
    workingDir: resolved,
    exists: true,
    isGit: true,
    currentBranch,
    remoteUrl,
    statusSummary,
    uncommittedFiles,
    recentCommits,
    documents,
  };
}

export async function runProjectGitCommand(
  workingDir: string,
  rawCommand: string
): Promise<{ success: boolean; code: number; stdout: string; stderr: string; command: string }> {
  const trimmed = rawCommand.trim();
  const cmdStr = trimmed.startsWith('git ') ? trimmed.slice(4).trim() : (trimmed === 'git' ? 'status' : trimmed);

  if (!cmdStr) {
    return { success: false, code: 1, stdout: '', stderr: '命令不能为空', command: trimmed };
  }

  if (/[\&\|\;\`\$\<\>]/.test(cmdStr)) {
    return { success: false, code: 1, stdout: '', stderr: '出于安全考虑，禁止包含管道、重定向或命令连接符', command: trimmed };
  }

  const tokens: string[] = [];
  const regex = /[^\s"']+|"([^"]*)"|'([^']*)'/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cmdStr)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[0]);
  }

  if (tokens.length === 0) {
    return { success: false, code: 1, stdout: '', stderr: '命令解析失败', command: trimmed };
  }

  return new Promise((resolve) => {
    const child = spawn('git', tokens, { cwd: workingDir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('exit', (code) => {
      resolve({
        success: code === 0,
        code: code ?? 1,
        stdout: stdout.slice(0, 100_000),
        stderr: stderr.slice(0, 100_000),
        command: `git ${tokens.join(' ')}`,
      });
    });
    child.on('error', (err) => {
      resolve({
        success: false,
        code: 1,
        stdout: '',
        stderr: `执行失败: ${err.message}`,
        command: `git ${tokens.join(' ')}`,
      });
    });
  });
}

/**
 * Create or reuse an isolated Git Worktree directory for a card.
 * Path: <workingDir>/.worktrees/<cardId>
 */
export async function ensureCardWorktree(
  workingDir: string,
  cardId: string,
  branchName: string
): Promise<{ success: boolean; worktreePath: string; branch: string; isNew: boolean; error?: string }> {
  const base = path.resolve(workingDir);
  const worktreeDir = path.join(base, '.worktrees');
  const cardWorktreePath = path.join(worktreeDir, cardId);

  try {
    if (!fs.existsSync(worktreeDir)) {
      fs.mkdirSync(worktreeDir, { recursive: true });
    }

    if (fs.existsSync(cardWorktreePath)) {
      return { success: true, worktreePath: cardWorktreePath, branch: branchName, isNew: false };
    }

    // Check if branch exists
    let branchExists = false;
    try {
      await spawnGit(base, ['rev-parse', '--verify', branchName]);
      branchExists = true;
    } catch {}

    if (branchExists) {
      await spawnGit(base, ['worktree', 'add', cardWorktreePath, branchName]);
    } else {
      await spawnGit(base, ['worktree', 'add', '-b', branchName, cardWorktreePath]);
    }

    return { success: true, worktreePath: cardWorktreePath, branch: branchName, isNew: true };
  } catch (err: any) {
    return { success: false, worktreePath: base, branch: branchName, isNew: false, error: err?.message || String(err) };
  }
}

/**
 * Remove an existing Git Worktree for a card
 */
export async function removeCardWorktree(
  workingDir: string,
  cardId: string
): Promise<{ success: boolean; error?: string }> {
  const base = path.resolve(workingDir);
  const cardWorktreePath = path.join(base, '.worktrees', cardId);

  try {
    if (fs.existsSync(cardWorktreePath)) {
      await spawnGit(base, ['worktree', 'remove', '--force', cardWorktreePath]);
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

/**
 * List all active worktrees
 */
export async function listCardWorktrees(
  workingDir: string
): Promise<Array<{ path: string; head: string; branch: string }>> {
  try {
    const out = await spawnGit(workingDir, ['worktree', 'list', '--porcelain']);
    const worktrees: Array<{ path: string; head: string; branch: string }> = [];
    const blocks = out.split('\n\n').filter(Boolean);
    for (const b of blocks) {
      const lines = b.split('\n');
      let wtPath = '';
      let head = '';
      let branch = '';
      for (const l of lines) {
        if (l.startsWith('worktree ')) wtPath = l.slice(9).trim();
        else if (l.startsWith('HEAD ')) head = l.slice(5).trim();
        else if (l.startsWith('branch ')) branch = l.slice(7).trim().replace('refs/heads/', '');
      }
      if (wtPath) worktrees.push({ path: wtPath, head, branch });
    }
    return worktrees;
  } catch {
    return [];
  }
}

/**
 * Generate a clean semantic git branch name from card metadata (title, role, tags, id).
 */
export function generateSemanticBranchName(card: {
  id: string;
  title: string;
  agent_role?: string | null;
  tags?: string[];
}): string {
  const title = (card.title || '').trim();
  const lower = title.toLowerCase();

  let prefix = 'feat';
  if (/修复|fix|bug|解决|异常|报错/i.test(lower)) prefix = 'fix';
  else if (/重构|refactor|优化|optimize/i.test(lower)) prefix = 'refactor';
  else if (/文档|doc/i.test(lower)) prefix = 'docs';
  else if (card.agent_role === 'qa') prefix = 'qa';
  else if (card.agent_role === 'deploy') prefix = 'deploy';

  const keywordMap: Array<[RegExp, string]> = [
    [/博客|blog/i, 'blog'],
    [/登录|认证|鉴权|auth|login/i, 'auth'],
    [/草稿|draft/i, 'draft'],
    [/分类|category/i, 'category'],
    [/点赞|like/i, 'like'],
    [/日间|夜间|主题|theme|dark|light/i, 'theme'],
    [/标签|tag/i, 'tag'],
    [/后台|管理|admin/i, 'admin'],
    [/系统|平台|system/i, 'system'],
    [/前端|界面|玻璃|ui|glass/i, 'ui'],
    [/后端|接口|服务|api|backend/i, 'api'],
    [/数据库|存储|sqlite|db/i, 'db'],
    [/测试|用例|test/i, 'test'],
    [/部署|deploy/i, 'deploy'],
  ];

  const slugs: string[] = [];
  for (const [re, token] of keywordMap) {
    if (re.test(title) && !slugs.includes(token)) {
      slugs.push(token);
      if (slugs.length >= 3) break;
    }
  }

  // Fallback to ASCII words from title if no Chinese/mapped keywords matched
  if (slugs.length === 0) {
    const asciiWords = title
      .replace(/[^a-zA-Z0-9\s-]/g, ' ')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(w => w.length >= 2)
      .slice(0, 3);
    slugs.push(...asciiWords);
  }

  const shortId = card.id.replace(/^card_/, '').split('_').pop()?.slice(0, 6) || card.id.slice(-6);
  const slugPart = slugs.length > 0 ? `${slugs.join('-')}-${shortId}` : `task-${shortId}`;
  return `${prefix}/${slugPart}`.replace(/[^a-z0-9/_-]/g, '-').replace(/-+/g, '-');
}

/**
 * Bind a remote Git URL (e.g. https://github.com/shmilyhcl/blog.git) to a working directory.
 * Initializes git if needed and configures `origin` remote.
 */
export async function bindGitRemoteRepo(
  workingDir: string,
  remoteUrl: string
): Promise<{ success: boolean; workingDir: string; remoteUrl: string; message: string }> {
  const resolved = path.resolve(workingDir);
  const trimmedUrl = remoteUrl.trim();
  if (!trimmedUrl) {
    return { success: false, workingDir: resolved, remoteUrl: '', message: 'Git 仓库地址不能为空' };
  }

  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }

  let isGit = false;
  try {
    const out = await spawnGit(resolved, ['rev-parse', '--is-inside-work-tree']);
    isGit = out.trim() === 'true';
  } catch {
    isGit = false;
  }

  try {
    if (!isGit) {
      // If directory is empty, we can try cloning directly; otherwise git init + remote add
      const entries = fs.readdirSync(resolved).filter(f => f !== '.DS_Store');
      if (entries.length === 0) {
        try {
          await spawnGit(path.dirname(resolved), ['clone', trimmedUrl, path.basename(resolved)]);
          return { success: true, workingDir: resolved, remoteUrl: trimmedUrl, message: `已从远端仓库克隆至 ${resolved}` };
        } catch {
          // Remote might be empty or unreachable; fall back to git init
        }
      }
      await spawnGit(resolved, ['init']);
    }

    // Set or add origin remote
    let hasOrigin = false;
    try {
      await spawnGit(resolved, ['remote', 'get-url', 'origin']);
      hasOrigin = true;
    } catch {
      hasOrigin = false;
    }

    if (hasOrigin) {
      await spawnGit(resolved, ['remote', 'set-url', 'origin', trimmedUrl]);
    } else {
      await spawnGit(resolved, ['remote', 'add', 'origin', trimmedUrl]);
    }

    // Best-effort fetch (never fail if offline or repo is empty)
    try {
      await spawnGit(resolved, ['fetch', 'origin']);
    } catch { /* ignore */ }

    return {
      success: true,
      workingDir: resolved,
      remoteUrl: trimmedUrl,
      message: `已绑定远端仓库 origin -> ${trimmedUrl}`,
    };
  } catch (err: any) {
    return {
      success: false,
      workingDir: resolved,
      remoteUrl: trimmedUrl,
      message: `绑定远端仓库失败: ${err?.message || String(err)}`,
    };
  }
}

/**
 * Ensure a card has a semantic Git branch created and checked out in workingDir.
 */
export async function ensureCardGitBranch(
  workingDir: string,
  card: { id: string; title: string; git_branch?: string | null; agent_role?: string | null; tags?: string[] },
  remoteUrl?: string | null
): Promise<{ success: boolean; branch: string; created: boolean; message: string }> {
  const resolved = path.resolve(workingDir);
  const branch = card.git_branch?.trim() || generateSemanticBranchName(card);
  const created = !card.git_branch?.trim();

  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }

  if (remoteUrl && remoteUrl.trim()) {
    await bindGitRemoteRepo(resolved, remoteUrl.trim());
  }

  let isGit = false;
  try {
    const out = await spawnGit(resolved, ['rev-parse', '--is-inside-work-tree']);
    isGit = out.trim() === 'true';
  } catch {
    isGit = false;
  }

  try {
    if (!isGit) {
      await spawnGit(resolved, ['init']);
    }

    // Check if repository has at least one commit (HEAD exists)
    let hasHead = false;
    try {
      await spawnGit(resolved, ['rev-parse', '--verify', 'HEAD']);
      hasHead = true;
    } catch {
      hasHead = false;
    }

    if (!hasHead) {
      // Create initial commit or switch orphan branch
      await spawnGit(resolved, ['checkout', '-B', branch]);
    } else {
      await spawnGit(resolved, ['checkout', '-B', branch]);
    }

    return {
      success: true,
      branch,
      created,
      message: `已${created ? '自动创建并' : ''}切换至分支 ${branch}`,
    };
  } catch (err: any) {
    return {
      success: false,
      branch,
      created: false,
      message: `创建/切换分支失败: ${err?.message || String(err)}`,
    };
  }
}

// Re-export types consumed by the caller
export type { AgentRun } from './types';