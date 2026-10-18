import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getCardComments, addCommentToCard, removeCardComment } from './larkCommentService';
import * as sqlite from '../db/sqlite';
import { Card } from '../types';

vi.mock('../db/sqlite', () => ({
  addCardComment: vi.fn(),
  listCardComments: vi.fn(),
  deleteCardComment: vi.fn(),
}));

describe('larkCommentService', () => {
  const dummyCard: Card = {
    id: 'c-test',
    board_id: 'b-test',
    sprint_id: null,
    title: '用户中心评论重构',
    description: '支持多端评论',
    status: 'in_progress',
    priority: 1,
    tags: [],
    grid_x: 0,
    grid_y: 0,
    grid_w: 1,
    grid_h: 1,
    order_index: 0,
    agent_run_id: null,
    agent_status: 'idle',
    agent_summary: null,
    external_ref: 'FEISHU:task-888',
    external_url: 'https://feishu.cn/task/888',
    source: 'feishu',
    created_at: '',
    updated_at: '',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists card comments from db', async () => {
    vi.mocked(sqlite.listCardComments).mockReturnValue([
      { id: 'cmt-1', card_id: 'c-test', author: 'QA', content: '测试通过', source: 'local', created_at: '' },
    ]);

    const comments = await getCardComments(dummyCard);
    expect(comments).toHaveLength(1);
    expect(comments[0].content).toBe('测试通过');
  });

  it('adds comment and handles local fallback without token', async () => {
    vi.mocked(sqlite.addCardComment).mockReturnValue({
      id: 'cmt-2',
      card_id: 'c-test',
      author: '架构师',
      content: '安全审计已过',
      source: 'local',
      created_at: '',
    });

    const res = await addCommentToCard(dummyCard, {
      author: '架构师',
      content: '安全审计已过',
      syncToFeishu: true,
    });

    expect(res.comment.id).toBe('cmt-2');
    expect(res.syncedToFeishu).toBe(false);
    expect(res.message).toContain('未配置飞书 API Token');
  });

  it('rejects empty comment', async () => {
    await expect(addCommentToCard(dummyCard, { author: '张三', content: '' })).rejects.toThrow(
      '评论内容不能为空'
    );
  });
});
