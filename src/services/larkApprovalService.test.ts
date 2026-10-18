import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createReleaseApproval, listReleaseApprovals } from './larkApprovalService';
import * as projectTooling from '../projectTooling';
import { Card } from '../types';

vi.mock('../projectTooling', () => ({
  getCurrentBranch: vi.fn(),
  getRecentCommits: vi.fn(),
}));

describe('larkApprovalService', () => {
  const dummyCard: Card = {
    id: 'c1',
    board_id: 'b1',
    sprint_id: null,
    title: '用户登录流程优化',
    description: '支持双因子认证',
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
    created_at: '',
    updated_at: '',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(projectTooling.getCurrentBranch).mockResolvedValue('release/v1.0.0');
    vi.mocked(projectTooling.getRecentCommits).mockResolvedValue([
      { sha: 'abcdef1234567890', author: 'Agent', date: '2026-10-18', subject: 'feat: add MFA support' },
    ]);
  });

  it('creates release approval and aggregates card & git details', async () => {
    const res = await createReleaseApproval({
      boardId: 'b1',
      version: 'v1.0.0',
      title: '2026-10-18 生产发布',
      description: '优化登录与安全性',
      cardIds: ['c1'],
      cards: [dummyCard],
      applicant: '李工',
      workingDir: '/mock/dir',
    });

    expect(res.success).toBe(true);
    expect(res.version).toBe('v1.0.0');
    expect(res.summary).toContain('### 🚀 发版上线审批单 [v1.0.0]');
    expect(res.summary).toContain('用户登录流程优化');
    expect(res.summary).toContain('feat: add MFA support');
    expect(res.status).toBe('submitted');

    const history = listReleaseApprovals('b1');
    expect(history.length).toBeGreaterThan(0);
  });
});
