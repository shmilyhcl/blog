import path from 'path';
import { spawn } from 'child_process';
import { Card } from '../types';
import { getCurrentBranch, getProjectRepoInfo, getCardGitDiff } from '../projectTooling';
import { listChecklistItems } from '../db/sqlite';

export interface PullRequestDetails {
  prTitle: string;
  prBody: string;
  headBranch: string;
  baseBranch: string;
  compareUrl?: string;
  remoteUrl?: string;
  filesChanged: string[];
}

/**
 * Parse remote url into web compare URL (supports GitHub, GitLab, etc.)
 */
function buildCompareUrl(remoteUrl: string, baseBranch: string, headBranch: string, title: string, body: string): string | undefined {
  if (!remoteUrl) return undefined;

  let cleanUrl = remoteUrl.trim();
  // Handle git@github.com:owner/repo.git
  if (cleanUrl.startsWith('git@')) {
    cleanUrl = cleanUrl.replace(/^git@([^:]+):/, 'https://$1/').replace(/\.git$/, '');
  } else if (cleanUrl.endsWith('.git')) {
    cleanUrl = cleanUrl.replace(/\.git$/, '');
  }

  try {
    if (cleanUrl.includes('github.com')) {
      const q = new URLSearchParams({
        expand: '1',
        title,
        body,
      });
      return `${cleanUrl}/compare/${baseBranch}...${headBranch}?${q.toString()}`;
    } else if (cleanUrl.includes('gitlab.com') || cleanUrl.includes('gitlab')) {
      const q = new URLSearchParams({
        'merge_request[source_branch]': headBranch,
        'merge_request[target_branch]': baseBranch,
        'merge_request[title]': title,
        'merge_request[description]': body,
      });
      return `${cleanUrl}/-/merge_requests/new?${q.toString()}`;
    }
  } catch {}

  return undefined;
}

/**
 * Generate formatted PR Title, Markdown Body, and Web 1-click URL
 */
export async function generatePullRequestDetails(
  card: Card,
  workingDir: string,
  baseBranch = 'main'
): Promise<PullRequestDetails> {
  const currentBranch = await getCurrentBranch(workingDir);
  const repoInfo = await getProjectRepoInfo(workingDir);
  const checklist = listChecklistItems(card.id);
  const gitDiff = await getCardGitDiff(workingDir);

  const doneItems = checklist.filter(i => Boolean(i.done));
  const undoneItems = checklist.filter(i => !Boolean(i.done));

  const cleanRef = card.external_ref ? card.external_ref.split(':').pop() : '';
  const prTitle = cleanRef ? `feat(${cleanRef}): ${card.title}` : `feat: ${card.title}`;

  const bodySections: string[] = [];

  // Section 1: Background & Target
  bodySections.push(`## 🎯 需求背景与目标\n${card.description?.trim() || card.title}`);

  // Section 2: Implemented Checklist
  if (checklist.length > 0) {
    const checklistLines: string[] = ['## 🛠️ 主要变更事项 (Checklist)'];
    doneItems.forEach(i => checklistLines.push(`- [x] ${i.title}`));
    undoneItems.forEach(i => checklistLines.push(`- [ ] ${i.title}`));
    bodySections.push(checklistLines.join('\n'));
  }

  // Section 3: Acceptance Criteria & Self-Verification
  if (Array.isArray(card.acceptance) && card.acceptance.length > 0) {
    const accLines: string[] = ['## ✅ 验收标准与测试证明'];
    card.acceptance.forEach(acc => accLines.push(`- [x] ${acc}`));
    bodySections.push(accLines.join('\n'));
  }

  // Section 4: External Task Tracking
  const taskRef = card.external_url
    ? `[${card.source || '外部任务'}](${card.external_url})`
    : (card.external_ref ? `\`${card.external_ref}\`` : '看板本地创建');
  bodySections.push(`## 📦 关联任务\n${taskRef}`);

  // Section 5: Stats summary
  if (gitDiff.filesChanged.length > 0) {
    bodySections.push(`## 📝 改动文件清单 (${gitDiff.filesChanged.length})\n${gitDiff.filesChanged.map(f => `- \`${f}\``).join('\n')}`);
  }

  const prBody = bodySections.join('\n\n');
  const headBranch = currentBranch || 'feature-branch';
  const compareUrl = buildCompareUrl(repoInfo.remoteUrl, baseBranch, headBranch, prTitle, prBody);

  return {
    prTitle,
    prBody,
    headBranch,
    baseBranch,
    compareUrl,
    remoteUrl: repoInfo.remoteUrl,
    filesChanged: gitDiff.filesChanged,
  };
}

// ─── Optional real PR creation via the GitHub CLI (`gh`) ───────────────────

export interface GhPrCreation {
  /** false → gh is not installed / not usable on this machine */
  attempted: boolean;
  created: boolean;
  prUrl?: string;
  error?: string;
}

interface GhRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError?: string;
}

function runGh(args: string[], cwd: string, timeoutSec = 90): Promise<GhRunResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('gh', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      resolve({ code: null, stdout: '', stderr: '', spawnError: e?.message || String(e) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* already dead */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already dead */ } }, 5000).unref?.();
    }, timeoutSec * 1000);
    timer.unref?.();
    const settle = (r: GhRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    child.stdout?.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr?.on('data', (c: Buffer) => { stderr += c.toString(); });
    child.on('error', (err: Error) => settle({ code: null, stdout, stderr, spawnError: err.message }));
    child.on('exit', (code) => settle({ code, stdout, stderr }));
  });
}

function parseGhPrUrl(stdout: string): string | undefined {
  try {
    const parsed = JSON.parse(stdout);
    return typeof parsed?.url === 'string' ? parsed.url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Create the PR for real with `gh pr create`, run inside the card's
 * workingDir (gh infers repo + auth from the git checkout / gh login).
 * When the PR already exists, resolves to its URL instead of failing.
 * Requires the head branch to be pushed to the remote.
 */
export async function createPullRequestViaGh(
  opts: { title: string; body: string; baseBranch: string; headBranch: string },
  workingDir: string
): Promise<GhPrCreation> {
  const r = await runGh([
    'pr', 'create',
    '--title', opts.title,
    '--body', opts.body,
    '--base', opts.baseBranch,
    '--head', opts.headBranch,
  ], workingDir);

  if (r.spawnError) {
    return { attempted: false, created: false, error: `gh CLI 不可用（${r.spawnError}）— 请安装并登录 gh，或使用下方网页链接发起` };
  }
  if (r.code === 0) {
    const url = r.stdout.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean).pop();
    return { attempted: true, created: true, prUrl: url };
  }

  const combined = `${r.stderr}\n${r.stdout}`;
  if (/already exists/i.test(combined)) {
    const view = await runGh(['pr', 'view', opts.headBranch, '--json', 'url'], workingDir);
    const url = view.code === 0 ? parseGhPrUrl(view.stdout) : undefined;
    if (url) return { attempted: true, created: true, prUrl: url, error: '该分支已有 PR，已定位到既有 PR' };
    return { attempted: true, created: false, error: 'PR 已存在，但获取既有 PR 链接失败（gh pr view 无输出）' };
  }

  const needsPush = /no commits|not pushed|diverged|doesn't exist|does not exist|find.*remote|source branch/i.test(combined);
  const hint = needsPush ? '（提示：gh 只能对已推送的分支建 PR —— 先在工作目录执行 git push -u origin HEAD 后重试）' : '';
  return { attempted: true, created: false, error: `${combined.trim().slice(0, 400)}${hint}` };
}
