import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generatePullRequestDetails } from './pullRequestService';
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
