import path from 'path';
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
