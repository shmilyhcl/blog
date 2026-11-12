/**
 * Feishu comment flow — inbound bridge between the Feishu task discussion
 * feed and the card comment feed (the accumulating context channel the
 * readiness gate re-reads on every re-check).
 *
 * Two channels:
 *  A. Poll: `syncFeishuCommentsForBoard` runs best-effort after each task
 *     source sync, pulling task-v2 comments for cards with an external_ref
 *     (requires FEISHU_APP_TOKEN / LARK_ACCESS_TOKEN).
 *  B. Push: `POST /api/integrations/feishu/comments` accepts flat JSON from
 *     any Feishu-side automation (relay script, bot, event subscription
 *     bridge); cards resolve by card_id, external_ref (`<sourceId>:<ref>`)
 *     or raw task_guid.
 *
 * Dedupe: (author, content) pair among the card's existing feishu comments —
 * both channels are at-least-once by nature. Waiting cards get a cheap
 * summary hint on inbound context (never an automatic LLM call — quota
 * discipline; the recheck stays explicit/next-kickoff).
 */
import { getCard, listBoards, listCards, addCardComment, updateCard, listCardComments } from '../db/sqlite';
import type { Card } from '../types';

const FEISHU_API_BASE = 'https://open.feishu.cn/open-apis';

function feishuToken(): string | null {
  return process.env.FEISHU_APP_TOKEN || process.env.LARK_ACCESS_TOKEN || null;
}

function isDuplicateComment(cardId: string, author: string, content: string): boolean {
  return listCardComments(cardId).some((c: any) =>
    c.source === 'feishu' && c.author === author && String(c.content || '').trim() === content
  );
}

export function resolveCardByFeishuRef(input: {
  card_id?: string;
  external_ref?: string;
  task_guid?: string;
}): Card | undefined {
  if (input.card_id) return getCard(input.card_id);
  for (const b of listBoards()) {
    for (const c of listCards(b.id)) {
      if (!c.external_ref) continue;
      if (input.external_ref && c.external_ref === input.external_ref) return c;
      if (input.task_guid && c.external_ref.split(':').pop() === input.task_guid) return c;
    }
  }
  return undefined;
}

export interface IngestFeishuCommentInput {
  card_id?: string;
  external_ref?: string;
  task_guid?: string;
  author?: string;
  content?: string;
}

export interface IngestResult {
  ok: boolean;
  cardId?: string;
  deduped?: boolean;
  error?: string;
}

/**
 * Channel B handler: persist one inbound Feishu comment onto the card feed.
 * Never throws; carries its own error in the result.
 */
export function ingestFeishuComment(input: IngestFeishuCommentInput): IngestResult {
  const content = String(input.content || '').trim();
  if (!content) return { ok: false, error: 'content 不能为空' };

  const card = resolveCardByFeishuRef(input);
  if (!card) {
    return { ok: false, error: '未找到匹配的卡片（提供 card_id / external_ref / task_guid 任一）' };
  }

  const author = `飞书:${String(input.author || '飞书用户').trim() || '飞书用户'}`;
  const trimmed = content.slice(0, 2000);
  if (isDuplicateComment(card.id, author, trimmed)) {
    return { ok: true, cardId: card.id, deduped: true };
  }
  addCardComment(card.id, author, trimmed, 'feishu');

  if (card.clarify_state === 'waiting') {
    const inboundCount = listCardComments(card.id).filter((c: any) => c.source === 'feishu').length;
    updateCard(card.id, {
      agent_summary: `🟡 等待澄清 · 已收到 ${inboundCount} 条飞书补充，可点「重新评估上下文」或等下轮启动流水自动复核`,
    });
  }
  return { ok: true, cardId: card.id };
}

interface FeishuCommentItem {
  comment_id?: string;
  content?: { text?: string } | string;
  rich_content?: { text?: string } | string;
  owner?: { display_name?: string; name?: string; user_id?: string };
}

function extractCommentText(item: FeishuCommentItem): string {
  const pick = (v: any) => (typeof v === 'string' ? v : v?.text || '');
  return String(pick(item.content) || pick(item.rich_content) || '').trim();
}

/**
 * Channel A: pull task-v2 comments for a board's externally-linked cards.
 * Best-effort end to end; no token / no network → silent no-op.
 */
export async function syncFeishuCommentsForBoard(boardId: string, cap = 20): Promise<{ pulled: number }> {
  const token = feishuToken();
  if (!token) return { pulled: 0 };

  const cards = listCards(boardId).filter(c => c.external_ref && c.status !== 'done').slice(0, cap);
  let pulled = 0;
  for (const card of cards) {
    try {
      const taskId = String(card.external_ref).split(':').pop();
      if (!taskId) continue;
      const res = await fetch(`${FEISHU_API_BASE}/task/v2/tasks/${taskId}/comments?page_size=50`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) continue;
      const json = await res.json();
      const items: FeishuCommentItem[] = Array.isArray(json?.data?.items) ? json.data.items : [];
      for (const item of items) {
        const text = extractCommentText(item);
        if (!text) continue;
        const author = `飞书:${item.owner?.display_name || item.owner?.name || '飞书用户'}`;
        if (isDuplicateComment(card.id, author, text.slice(0, 2000))) continue;
        addCardComment(card.id, author, text.slice(0, 2000), 'feishu');
        pulled++;
      }
      if (card.clarify_state === 'waiting' && pulled > 0) {
        updateCard(card.id, {
          agent_summary: '🟡 等待澄清 · 已从飞书拉到新补充，可重新评估上下文',
        });
      }
    } catch { /* best effort per card */ }
  }
  return { pulled };
}
