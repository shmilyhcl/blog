/**
 * Feishu comment backflow tests — inbound comment ingestion (Channel B),
 * dedupe, waiting-card hint, and comment polling (Channel A with mocked fetch).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

let sqlite: any;
let flow: typeof import('./feishuCommentFlow');
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-flow-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'flow.db');
  process.env.FEISHU_APP_TOKEN = 'test-token';
  sqlite = await import('../db/sqlite');
  flow = await import('./feishuCommentFlow');
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  delete process.env.FEISHU_APP_TOKEN;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ingestFeishuComment (Channel B)', () => {
  it('resolves by external_ref and appends the comment to the card feed', () => {
    const b = sqlite.createBoard({ title: 'FB', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '对接支付', status: 'backlog', external_ref: 'ts1:task-abc' });

    const r = flow.ingestFeishuComment({ external_ref: 'ts1:task-abc', author: '王工', content: '用微信支付，目录 src/payments' });
    expect(r.ok).toBe(true);
    expect(r.cardId).toBe(cardId);

    const comments = sqlite.listCardComments(cardId);
    expect(comments).toHaveLength(1);
    expect(comments[0].author).toBe('飞书:王工');
    expect(comments[0].source).toBe('feishu');
  });

  it('resolves by task_guid and dedupes repeated deliveries', () => {
    const b = sqlite.createBoard({ title: 'FB2', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '任务', status: 'todo', external_ref: 'ts2:task-guid-9' });

    const first = flow.ingestFeishuComment({ task_guid: 'task-guid-9', author: '李工', content: '接口契约见附件' });
    expect(first.ok).toBe(true);
    const dup = flow.ingestFeishuComment({ task_guid: 'task-guid-9', author: '李工', content: '接口契约见附件' });
    expect(dup.ok).toBe(true);
    expect(dup.deduped).toBe(true);
    expect(sqlite.listCardComments(cardId)).toHaveLength(1);
  });

  it('hints waiting cards about the new inbound context (no LLM involved)', () => {
    const b = sqlite.createBoard({ title: 'FB3', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '迁移数据库', status: 'todo', external_ref: 'ts3:guid-77' });
    sqlite.updateCard(cardId, { clarify_state: 'waiting', clarify_questions: ['迁到哪个库？'] });

    flow.ingestFeishuComment({ external_ref: 'ts3:guid-77', author: '王工', content: '迁到 PG 16' });
    const card = sqlite.getCard(cardId);
    expect(card.clarify_state).toBe('waiting');
    expect(card.agent_summary).toContain('飞书补充');
  });

  it('rejects unknown cards and empty content', () => {
    expect(flow.ingestFeishuComment({ external_ref: 'nope:x', content: 'hi' }).ok).toBe(false);
    expect(flow.ingestFeishuComment({ card_id: 'whatever', content: '' }).ok).toBe(false);
  });
});

describe('syncFeishuCommentsForBoard (Channel A)', () => {
  it('pulls task-v2 comments onto card feeds and dedupes the next pull', async () => {
    const b = sqlite.createBoard({ title: 'FB4', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '外部任务卡', status: 'todo', external_ref: 'ts4:guid-42' });

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          items: [
            { comment_id: 'c1', content: { text: '验收标准：沙箱支付成功' }, owner: { display_name: '赵工' } },
            { comment_id: 'c2', content: { text: '目录是 src/payments' }, owner: { name: '钱工' } },
          ],
        },
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as any);

    const first = await flow.syncFeishuCommentsForBoard(b);
    expect(first.pulled).toBe(2);
    const comments = sqlite.listCardComments(cardId);
    expect(comments.filter((c: any) => c.source === 'feishu')).toHaveLength(2);
    expect(comments.some((c: any) => c.author === '飞书:赵工')).toBe(true);

    const second = await flow.syncFeishuCommentsForBoard(b);
    expect(second.pulled).toBe(0);
    expect(sqlite.listCardComments(cardId).filter((c: any) => c.source === 'feishu')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is a silent no-op without a token', async () => {
    delete process.env.FEISHU_APP_TOKEN;
    delete process.env.LARK_ACCESS_TOKEN;
    const b = sqlite.createBoard({ title: 'FB5', agent_type: 'claude' });
    const r = await flow.syncFeishuCommentsForBoard(b);
    expect(r.pulled).toBe(0);
    process.env.FEISHU_APP_TOKEN = 'test-token';
  });
});

describe('feishu bidirectional wake & card-action', () => {
  it('ingestFeishuCommentAndWake clears clarify_state and dispatches waiting card', async () => {
    const b = sqlite.createBoard({ title: 'FB-Wake', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '支付接口', status: 'todo' });
    sqlite.updateCard(cardId, { clarify_state: 'waiting' });

    const dispatchFn = vi.fn(async () => ({ ok: true }));
    const res = await flow.ingestFeishuCommentAndWake(
      { card_id: cardId, author: '李四', content: '使用沙箱环境 v2 接口' },
      { dispatchFn },
    );

    expect(res.ok).toBe(true);
    expect(res.woken).toBe(true);
    expect(dispatchFn).toHaveBeenCalledWith(b, cardId);
    expect(sqlite.getCard(cardId)?.clarify_state).toBe('none');
  });

  it('handleFeishuCardAction responds to url_verification challenge', async () => {
    const res = await flow.handleFeishuCardAction({ type: 'url_verification', challenge: 'abc-123' });
    expect(res.ok).toBe(true);
    expect(res.challenge).toBe('abc-123');
  });

  it('handleFeishuCardAction wakes and rejects cards via card.action.trigger payload', async () => {
    const b = sqlite.createBoard({ title: 'FB-CardAction', agent_type: 'claude' });
    const cardId = sqlite.createCard({ board_id: b, title: '登录页', status: 'review' });
    const dispatchFn = vi.fn(async () => ({ ok: true }));

    const wakeRes = await flow.handleFeishuCardAction(
      {
        operator: { open_id: 'ou_123' },
        action: { value: { action: 'wake_clarify', cardId } },
      },
      { dispatchFn },
    );
    expect(wakeRes.ok).toBe(true);
    expect(wakeRes.woken).toBe(true);
    expect(dispatchFn).toHaveBeenCalledTimes(1);

    const rejectRes = await flow.handleFeishuCardAction(
      {
        operator: { open_id: 'ou_123' },
        action: {
          value: { action: 'reject_redispatch', cardId },
          form_value: { reason: '按钮颜色不对' },
        },
      },
      { dispatchFn },
    );
    expect(rejectRes.ok).toBe(true);
    expect(rejectRes.woken).toBe(true);
    expect(sqlite.getCard(cardId)?.status).toBe('todo');
    expect(dispatchFn).toHaveBeenCalledTimes(2);
  });
});
