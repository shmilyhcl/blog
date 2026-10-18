import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sendLarkCardBroadcast } from './larkBroadcastService';
import * as sqlite from '../db/sqlite';
import { Card } from '../types';

vi.mock('../db/sqlite', () => ({
  getSetting: vi.fn(),
}));

describe('larkBroadcastService', () => {
  const dummyCard: Card = {
    id: 'c1',
    board_id: 'b1',
    sprint_id: null,
    title: '用户通知系统改造',
    description: '接入飞书 Webhook 通知',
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

  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns failure when webhook url is missing', async () => {
    vi.mocked(sqlite.getSetting).mockReturnValue('');
    const res = await sendLarkCardBroadcast({ card: dummyCard });
    expect(res.success).toBe(false);
    expect(res.message).toContain('未配置飞书群机器人 Webhook 地址');
  });

  it('posts card payload to webhook and returns success on code 0', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ StatusCode: 0, msg: 'success' }),
    });
    globalThis.fetch = mockFetch as any;

    const res = await sendLarkCardBroadcast({
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/xxx',
      card: dummyCard,
      eventType: 'done',
      summary: '全部 344 项测试通过，完成回归',
      branch: 'feat/notifications',
      gitSha: 'a1b2c3d4e5f6',
    });

    expect(res.success).toBe(true);
    expect(res.message).toContain('已成功向飞书群推送通知卡片');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const callArgs = mockFetch.mock.calls[0];
    expect(callArgs[0]).toBe('https://open.feishu.cn/open-apis/bot/v2/hook/xxx');
    const sentBody = JSON.parse(callArgs[1].body);
    expect(sentBody.msg_type).toBe('interactive');
    expect(sentBody.card.header.title.content).toContain('【任务研发完成】');
    expect(sentBody.card.header.template).toBe('green');
    expect(sentBody.card.elements[0].text.content).toContain('**关联分支**：`feat/notifications`');
    expect(sentBody.card.elements[0].text.content).toContain('**最新 Commit**：`a1b2c3d`');
    expect(sentBody.card.elements[0].text.content).toContain('全部 344 项测试通过，完成回归');
  });

  it('handles remote error gracefully', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      json: vi.fn().mockResolvedValue({ code: 9999, msg: 'Invalid token' }),
    });
    globalThis.fetch = mockFetch as any;

    const res = await sendLarkCardBroadcast({
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/bad',
      card: dummyCard,
    });

    expect(res.success).toBe(false);
    expect(res.message).toContain('飞书推送响应异常');
  });
});
