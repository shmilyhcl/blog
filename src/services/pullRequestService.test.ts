import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import { generatePullRequestDetails, createPullRequestViaGh } from './pullRequestService';
import * as projectTooling from '../projectTooling';
import * as sqlite from '../db/sqlite';
import { Card } from '../types';

vi.mock('../projectTooling', () => ({
  getCurrentBranch: vi.fn(),
  getProjectRepoInfo: vi.fn(),
  getCardGitDiff: vi.fn(),
}));

vi.mock('../db/sqlite', () => ({
  listChecklistItems: vi.fn(),
}));

const ghState = vi.hoisted(() => ({
  calls: [] as { args: string[]; cwd?: string }[],
  /** Per-invocation plan keyed by the gh subcommand ("create" | "view"). */
  plan: {} as Record<string, { code?: number; stdout?: string; stderr?: string; spawnError?: string }>,
}));

vi.mock('child_process', () => ({
  spawn: vi.fn((_cmd: string, args: string[], opts?: { cwd?: string }) => {
    ghState.calls.push({ args, cwd: opts?.cwd });
    const sub = args[1]; // "create" | "view"
    const plan = ghState.plan[sub] ?? { code: 0, stdout: '', stderr: '' };
    const child = new EventEmitter() as any;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = vi.fn();
    setTimeout(() => {
      if (plan.stdout) child.stdout.emit('data', Buffer.from(plan.stdout));
      if (plan.stderr) child.stderr.emit('data', Buffer.from(plan.stderr));
      if (plan.spawnError) {
        child.emit('error', new Error(plan.spawnError));
      } else {
        child.emit('exit', plan.code ?? 0);
      }
    }, 0);
    return child;
  }),
}));

describe('pullRequestService', () => {
  const dummyCard: Card = {
    id: 'c123',
    board_id: 'b1',
    sprint_id: null,
    title: '实现登录页面优化',
    description: '重构登录逻辑，支持 OAuth2',
    acceptance: ['支持 GitHub 授权登录', '登录状态持久化在 Cookie'],
    external_ref: 'FEISHU:task-999',
    external_url: 'https://feishu.cn/task/999',
    status: 'done',
    priority: 1,
    tags: [],
    grid_x: 0,
    grid_y: 0,
    grid_w: 1,
    grid_h: 1,
    order_index: 0,
    agent_run_id: null,
    agent_status: 'completed',
    agent_summary: null,
    created_at: '2026-10-18T00:00:00.000Z',
    updated_at: '2026-10-18T00:00:00.000Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(projectTooling.getCurrentBranch).mockResolvedValue('feat/login-optimization');
    vi.mocked(projectTooling.getProjectRepoInfo).mockResolvedValue({
      workingDir: '/mock/working-dir',
      exists: true,
      isGit: true,
      currentBranch: 'feat/login-optimization',
      remoteUrl: 'https://github.com/my-org/my-app.git',
      statusSummary: 'clean',
      uncommittedFiles: [],
      recentCommits: [],
      documents: [],
    });
    vi.mocked(projectTooling.getCardGitDiff).mockResolvedValue({
      filesChanged: ['src/auth/login.tsx', 'src/auth/oauth.ts'],
      statusSummary: '2 files changed',
      diff: 'diff --git a/src/auth/login.tsx ...',
      branch: 'feat/login-optimization',
    });
    vi.mocked(sqlite.listChecklistItems).mockReturnValue([
      { id: 'chk-1', card_id: 'c123', title: '新增 OAuth 回调路由', done: 1, created_at: '' },
      { id: 'chk-2', card_id: 'c123', title: '补充 E2E 测试用例', done: 0, created_at: '' },
    ] as any);
  });

  it('generates well-structured PR title, body and compareUrl for GitHub repository', async () => {
    const res = await generatePullRequestDetails(dummyCard, '/mock/working-dir', 'main');

    expect(res.prTitle).toBe('feat(task-999): 实现登录页面优化');
    expect(res.headBranch).toBe('feat/login-optimization');
    expect(res.baseBranch).toBe('main');
    expect(res.filesChanged).toEqual(['src/auth/login.tsx', 'src/auth/oauth.ts']);

    // Check Body sections
    expect(res.prBody).toContain('## 🎯 需求背景与目标');
    expect(res.prBody).toContain('重构登录逻辑，支持 OAuth2');
    expect(res.prBody).toContain('## 🛠️ 主要变更事项 (Checklist)');
    expect(res.prBody).toContain('- [x] 新增 OAuth 回调路由');
    expect(res.prBody).toContain('- [ ] 补充 E2E 测试用例');
    expect(res.prBody).toContain('## ✅ 验收标准与测试证明');
    expect(res.prBody).toContain('- [x] 支持 GitHub 授权登录');
    expect(res.prBody).toContain('## 📦 关联任务');
    expect(res.prBody).toContain('[外部任务](https://feishu.cn/task/999)');
    expect(res.prBody).toContain('## 📝 改动文件清单 (2)');
    expect(res.prBody).toContain('- `src/auth/login.tsx`');

    // Check GitHub compare URL
    expect(res.compareUrl).toBeDefined();
    expect(res.compareUrl).toContain('https://github.com/my-org/my-app/compare/main...feat/login-optimization');
    expect(res.compareUrl).toContain('expand=1');
  });

  it('handles git@ ssh style remote and GitLab compare url correctly', async () => {
    vi.mocked(projectTooling.getProjectRepoInfo).mockResolvedValue({
      workingDir: '/mock/working-dir',
      exists: true,
      isGit: true,
      currentBranch: 'feat/test',
      remoteUrl: 'git@gitlab.com:team/project.git',
      statusSummary: 'clean',
      uncommittedFiles: [],
      recentCommits: [],
      documents: [],
    });

    const res = await generatePullRequestDetails(
      { ...dummyCard, external_ref: undefined, external_url: undefined },
      '/mock/working-dir',
      'master'
    );

    expect(res.prTitle).toBe('feat: 实现登录页面优化');
    expect(res.compareUrl).toContain('https://gitlab.com/team/project/-/merge_requests/new');
    expect(res.compareUrl).toContain('merge_request%5Bsource_branch%5D=feat%2Flogin-optimization');
    expect(res.compareUrl).toContain('merge_request%5Btarget_branch%5D=master');
  });
});

describe('createPullRequestViaGh', () => {
  const OPTS = { title: 'feat: x', body: 'body', baseBranch: 'main', headBranch: 'feat/x' };

  beforeEach(() => {
    ghState.calls = [];
    ghState.plan = {};
  });

  it('creates the PR and returns the URL from gh stdout', async () => {
    ghState.plan.create = { code: 0, stdout: 'https://github.com/o/r/pull/7\n' };
    const r = await createPullRequestViaGh(OPTS, '/tmp/wt');
    expect(r).toEqual({ attempted: true, created: true, prUrl: 'https://github.com/o/r/pull/7' });
    expect(ghState.calls[0].args).toEqual([
      'pr', 'create', '--title', 'feat: x', '--body', 'body', '--base', 'main', '--head', 'feat/x',
    ]);
    expect(ghState.calls[0].cwd).toBe('/tmp/wt');
  });

  it('reports gh as unavailable on spawn ENOENT without attempting', async () => {
    ghState.plan.create = { spawnError: 'spawn gh ENOENT' };
    const r = await createPullRequestViaGh(OPTS, '/tmp/wt');
    expect(r.attempted).toBe(false);
    expect(r.created).toBe(false);
    expect(r.error).toContain('gh CLI 不可用');
  });

  it('resolves to the existing PR when gh says it already exists', async () => {
    ghState.plan.create = { code: 1, stderr: 'GraphQL: A pull request for branch "feat/x" already exists' };
    ghState.plan.view = { code: 0, stdout: '{"url":"https://github.com/o/r/pull/3"}' };
    const r = await createPullRequestViaGh(OPTS, '/tmp/wt');
    expect(r.created).toBe(true);
    expect(r.prUrl).toBe('https://github.com/o/r/pull/3');
    expect(r.error).toContain('已有 PR');
    expect(ghState.calls[1].args).toContain('view');
  });

  it('surfaces the failure with a push hint when the head branch is not pushed', async () => {
    ghState.plan.create = { code: 1, stderr: 'gh: Could not find any remote refs to HEAD' };
    const r = await createPullRequestViaGh(OPTS, '/tmp/wt');
    expect(r.created).toBe(false);
    expect(r.error).toContain('git push');
  });

  it('passes through other gh failures verbatim', async () => {
    ghState.plan.create = { code: 1, stderr: 'gh: To get started with GitHub CLI, run: gh auth login' };
    const r = await createPullRequestViaGh(OPTS, '/tmp/wt');
    expect(r.created).toBe(false);
    expect(r.error).toContain('gh auth login');
  });
});
