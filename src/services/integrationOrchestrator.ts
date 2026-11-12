/**
 * Integration (联调) Orchestrator — deterministic branch merging before a
 * QA / Deploy card is dispatched.
 *
 * Super-Agent principle: "if code can decide it, don't hand it to the model."
 * Merging upstream feature branches into the integration branch is plain git
 * work done HERE, so the QA agent starts on a cleanly merged tree and only
 * has to fix build/test problems. Conflicts abort the merge, mark the card
 * for human/architect attention and block the dispatch — the model never
 * improvises merge strategy.
 */
import { runProjectGitCommand } from '../projectTooling';
import { withGitTreeLock } from './gitTreeMutex';
import type { Card } from '../types';

export interface IntegrationMergeOutcome {
  ok: boolean;
  integrationBranch: string;
  mergedBranches: string[];
  conflictBranch?: string;
  notes: string;
}

/** Cards whose dispatch is preceded by an upstream-branch merge. */
export function isIntegrationCard(card: Partial<Card>): boolean {
  return card.agent_role === 'qa' || card.agent_role === 'deploy';
}

/**
 * Ensure `card.git_branch` exists (fast-forwarded to its remote tip) and
 * merge every upstream branch into it with --no-ff. Returns an outcome that
 * is injected into the dispatch prompt as 【联调合并状态】.
 */
export async function prepareIntegrationBranch(
  card: Card,
  workingDir: string,
  upstreamBranches: Array<{ title: string; branch: string }>
): Promise<IntegrationMergeOutcome> {
  const branch = card.git_branch;
  if (!branch) {
    return { ok: true, integrationBranch: '', mergedBranches: [], notes: '卡片未设置工作分支，跳过联调合并' };
  }

  return withGitTreeLock(workingDir, () => prepareIntegrationBranchLocked(card, workingDir, upstreamBranches, branch));
}

async function prepareIntegrationBranchLocked(
  card: Card,
  workingDir: string,
  upstreamBranches: Array<{ title: string; branch: string }>,
  branch: string
): Promise<IntegrationMergeOutcome> {
  const run = (cmd: string) => runProjectGitCommand(workingDir, cmd);
  const safeMsg = (m: string) => JSON.stringify(m.replace(/[&|;`$<>]/g, ''));

  // 0. Refresh remote refs — upstream branches were pushed by other machines.
  await run('fetch origin --quiet');

  // 1. Check out the integration branch at its remote tip (fall back to a
  //    fresh branch when the remote ref does not exist yet).
  const atRemote = await run(`checkout -B ${branch} origin/${branch}`);
  if (!atRemote.success) {
    const fresh = await run(`checkout -B ${branch}`);
    if (!fresh.success) {
      return {
        ok: false,
        integrationBranch: branch,
        mergedBranches: [],
        conflictBranch: branch,
        notes: `无法检出联调分支 ${branch}（${(fresh.stderr || atRemote.stderr || '').trim().slice(0, 150)}）`,
      };
    }
  }

  // 2. Merge each upstream branch; on conflict abort and surface for a human.
  const mergedBranches: string[] = [];
  for (const up of upstreamBranches) {
    if (!up.branch || up.branch === branch) continue;
    const localRef = await run(`rev-parse --verify --quiet ${up.branch}`);
    const remoteRef = await run(`rev-parse --verify --quiet origin/${up.branch}`);
    if (!localRef.success && !remoteRef.success) {
      continue; // upstream agent hasn't pushed anything yet — nothing to merge
    }
    const merge = await run(
      `merge --no-ff --no-edit -m ${safeMsg(`merge ${up.branch} into ${branch} (联调编排自动合并)`)} ${up.branch}`
    );
    if (!merge.success) {
      await run('merge --abort');
      return {
        ok: false,
        integrationBranch: branch,
        mergedBranches,
        conflictBranch: up.branch,
        notes: `合并上游分支 ${up.branch}（${up.title}）产生冲突，已回滚 merge，需要人工或架构 Agent 先解决冲突`,
      };
    }
    mergedBranches.push(up.branch);
  }

  // 3. Publish the merged integration branch (best-effort).
  if (mergedBranches.length > 0) {
    const push = await run(`push origin ${branch}`);
    return {
      ok: true,
      integrationBranch: branch,
      mergedBranches,
      notes: `已自动合并 ${mergedBranches.join('、')} 到 ${branch}${push.success ? ' 并推送远端' : '（本地合并完成，推送远端失败）'}`,
    };
  }

  return {
    ok: true,
    integrationBranch: branch,
    mergedBranches,
    notes: '联调分支已就绪（上游分支暂无新提交可合并）',
  };
}
