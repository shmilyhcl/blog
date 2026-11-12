/**
 * Integration Orchestrator tests — deterministic pre-dispatch branch merging
 * against a real throwaway git repository (M3 联调编排器).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let repoDir: string;

const git = (cmd: string) => {
  return execSync(`git ${cmd}`, {
    cwd: repoDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
};

beforeAll(() => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intg-orch-test-'));
  git('init -b main');
  git('config user.email test@test.local');
  git('config user.name test');
  fs.writeFileSync(path.join(repoDir, 'base.txt'), 'base\n');
  git('add -A');
  git('commit -m base');
  // feat/a: adds its own file (merges cleanly)
  git('checkout -b feat/a');
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n');
  git('add -A');
  git('commit -m a');
  git('checkout main');
});

afterAll(() => {
  try { fs.rmSync(repoDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('integrationOrchestrator.prepareIntegrationBranch', () => {
  it('merges upstream branches into the integration branch deterministically', async () => {
    const { prepareIntegrationBranch } = await import('./integrationOrchestrator');
    const card: any = {
      id: 'card-int-1',
      title: '联调验证卡',
      git_branch: 'int/card-int-1-qa',
      agent_role: 'qa',
    };

    const out = await prepareIntegrationBranch(card, repoDir, [
      { title: '后端卡', branch: 'feat/a' },
      { title: '不存在的分支', branch: 'feat/ghost' },
    ]);

    expect(out.ok).toBe(true);
    expect(out.mergedBranches).toEqual(['feat/a']);
    expect(out.notes).toContain('feat/a');

    // Merged content is present and the integration branch is checked out & clean
    expect(fs.existsSync(path.join(repoDir, 'a.txt'))).toBe(true);
    expect(git('rev-parse --abbrev-ref HEAD').trim()).toBe('int/card-int-1-qa');
    expect(git('status --porcelain').trim()).toBe('');
  });

  it('aborts cleanly and reports the conflicting upstream branch', async () => {
    const { prepareIntegrationBranch } = await import('./integrationOrchestrator');
    // Two upstream branches editing the same line of base.txt
    git('checkout -b feat/conf1 main');
    fs.writeFileSync(path.join(repoDir, 'base.txt'), 'conf1\n');
    git('add -A');
    git('commit -m conf1');
    git('checkout -b feat/conf2 main');
    fs.writeFileSync(path.join(repoDir, 'base.txt'), 'conf2\n');
    git('add -A');
    git('commit -m conf2');
    git('checkout main');

    const card: any = {
      id: 'card-conf',
      title: '冲突联调卡',
      git_branch: 'int/card-conf-qa',
      agent_role: 'qa',
    };

    const out = await prepareIntegrationBranch(card, repoDir, [
      { title: '冲突一', branch: 'feat/conf1' },
      { title: '冲突二', branch: 'feat/conf2' },
    ]);

    expect(out.ok).toBe(false);
    expect(out.conflictBranch).toBe('feat/conf2');
    expect(out.notes).toContain('冲突');
    // Merge aborted: working tree must be clean again (no conflict markers left)
    expect(git('status --porcelain').trim()).toBe('');
  });
});
