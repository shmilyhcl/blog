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
import { getCard, listBoards, listCards, addCardComment, updateCard, listCardComments, addFleetEvent } from '../db/sqlite';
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
  cardId?: string;
  external_ref?: string;
  task_guid?: string;
  author?: string;
  content?: string;
  /** Default true when card is waiting for clarification; set false to record comment only. */
  autoWake?: boolean;
  /** Force wake & dispatch even if card is not in clarify_state === 'waiting'. */
  forceWake?: boolean;
}

export interface IngestResult {
  ok: boolean;
  cardId?: string;
  deduped?: boolean;
  woken?: boolean;
  wakeReason?: string;
  error?: string;
}

export interface FeishuWakeDeps {
  dispatchFn?: (boardId: string, cardId: string) => Promise<{ ok: boolean; error?: string }>;
  mergeFn?: (boardId: string, cardId: string) => Promise<{ ok: boolean; error?: string }>;
}

async function defaultDispatchCard(boardId: string, cardId: string): Promise<{ ok: boolean; error?: string }> {
  const port = process.env.PORT || '3000';
  const token = process.env.AUTH_TOKEN || '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/dispatch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'dispatch request failed' };
  }
}

async function defaultMergeCard(boardId: string, cardId: string): Promise<{ ok: boolean; error?: string }> {
  const port = process.env.PORT || '3000';
  const token = process.env.AUTH_TOKEN || '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/merge-to-main`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'merge request failed' };
  }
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

/**
 * Channel B+ wake handler: ingest a Feishu comment and, when the card is
 * waiting for clarification (or `forceWake` is set), automatically clear
 * `clarify_state` and dispatch the card so the Agent resumes immediately.
 */
export async function ingestFeishuCommentAndWake(
  input: IngestFeishuCommentInput,
  deps: FeishuWakeDeps = {},
): Promise<IngestResult> {
  const normalized: IngestFeishuCommentInput = {
    ...input,
    card_id: input.card_id || input.cardId,
  };
  const base = ingestFeishuComment(normalized);
  if (!base.ok || base.deduped || !base.cardId) return base;

  const card = getCard(base.cardId);
  if (!card) return base;

  const shouldWake = (card.clarify_state === 'waiting' && input.autoWake !== false) || Boolean(input.forceWake);
  if (!shouldWake) return { ...base, woken: false };

  updateCard(card.id, {
    clarify_state: 'none',
    agent_summary: '🟢 已收到飞书回复，正在唤醒 Agent 继续执行…',
  });
  addFleetEvent('feishu_wake', `飞书回复唤醒：${card.title}`, String(input.content || '').slice(0, 200), card.id, card.board_id);

  const dispatchFn = deps.dispatchFn || defaultDispatchCard;
  const dispatched = await dispatchFn(card.board_id, card.id);
  if (!dispatched.ok) {
    return {
      ...base,
      woken: false,
      wakeReason: `已写入飞书评论，但自动唤醒派发失败: ${dispatched.error || '未知错误'}`,
    };
  }
  return {
    ...base,
    woken: true,
    wakeReason: card.clarify_state === 'waiting' ? '澄清等待中收到飞书回复，已自动唤醒派发' : '已按飞书指令强制唤醒派发',
  };
}

export interface FeishuCardActionResult {
  ok: boolean;
  statusCode?: number;
  challenge?: string;
  toast?: { type: 'success' | 'info' | 'warning' | 'error'; content: string };
  cardId?: string;
  woken?: boolean;
  error?: string;
}

/**
 * Interactive Card callback handler (`POST /api/integrations/feishu/card-action`).
 * Supports Feishu Open Platform `url_verification`, `card.action.trigger` payloads,
 * and flat webhook JSON payloads to wake/resume/reject/merge a card from Feishu.
 */
export async function handleFeishuCardAction(
  payload: any,
  deps: FeishuWakeDeps = {},
): Promise<FeishuCardActionResult> {
  if (payload?.type === 'url_verification' && payload?.challenge) {
    return { ok: true, challenge: String(payload.challenge) };
  }

  const val = payload?.action?.value && typeof payload.action.value === 'object'
    ? payload.action.value
    : (payload || {});
  const action = String(val.action || payload?.action_type || '').trim();
  const card = resolveCardByFeishuRef({
    card_id: String(val.card_id || val.cardId || payload?.card_id || payload?.cardId || '').trim() || undefined,
    external_ref: val.external_ref,
    task_guid: val.task_guid,
  });

  if (!card) {
    return {
      ok: false,
      statusCode: 404,
      error: '未找到匹配的卡片',
      toast: { type: 'error', content: '未找到匹配的看板卡片' },
    };
  }

  const operator = String(val.author || payload?.operator?.open_id || payload?.user_id || '飞书用户').trim();
  const dispatchFn = deps.dispatchFn || defaultDispatchCard;
  const mergeFn = deps.mergeFn || defaultMergeCard;

  if (action === 'wake_clarify' || action === 'resume' || action === 'approve_dispatch') {
    const extraNote = String(payload?.action?.form_value?.note || val.note || '').trim();
    addCardComment(
      card.id,
      `飞书:${operator}`,
      extraNote ? `✅ 飞书卡片确认唤醒：${extraNote}` : '✅ 飞书卡片确认唤醒 Agent 继续执行',
      'feishu',
    );
    updateCard(card.id, {
      clarify_state: 'none',
      agent_summary: '🟢 飞书审批/确认唤醒，正在派发 Agent…',
    });
    addFleetEvent('feishu_wake', `飞书卡片唤醒：${card.title}`, `操作人: ${operator}`, card.id, card.board_id);
    const dispatched = await dispatchFn(card.board_id, card.id);
    if (!dispatched.ok) {
      return {
        ok: false,
        statusCode: 500,
        cardId: card.id,
        woken: false,
        error: dispatched.error,
        toast: { type: 'error', content: `唤醒失败: ${dispatched.error}` },
      };
    }
    return {
      ok: true,
      cardId: card.id,
      woken: true,
      toast: { type: 'success', content: `已唤醒「${card.title}」的 Agent` },
    };
  }

  if (action === 'reject_redispatch') {
    const reason = String(payload?.action?.form_value?.reason || val.reason || '飞书卡片驳回，请修正后重新交付').trim();
    addCardComment(card.id, `飞书:${operator}`, `🔴 飞书卡片驳回重派：${reason}`, 'feishu');
    updateCard(card.id, {
      status: 'todo',
      agent_status: 'idle',
      clarify_state: 'none',
      agent_summary: `飞书驳回重派：${reason.slice(0, 120)}`,
      acceptance_results: [
        ...(Array.isArray(card.acceptance_results) ? card.acceptance_results : []),
        { criterion: '飞书卡片终审驳回', passed: false, reason },
      ],
    });
    addFleetEvent('feishu_wake', `飞书卡片驳回重派：${card.title}`, reason.slice(0, 200), card.id, card.board_id);
    const dispatched = await dispatchFn(card.board_id, card.id);
    return {
      ok: dispatched.ok,
      statusCode: dispatched.ok ? 200 : 500,
      cardId: card.id,
      woken: dispatched.ok,
      error: dispatched.error,
      toast: dispatched.ok
        ? { type: 'info', content: `已打回并重派「${card.title}」` }
        : { type: 'error', content: `重派失败: ${dispatched.error}` },
    };
  }

  if (action === 'approve_merge') {
    const merged = await mergeFn(card.board_id, card.id);
    if (merged.ok) {
      addCardComment(card.id, `飞书:${operator}`, '🔀 飞书卡片已批准合并回主干', 'feishu');
      addFleetEvent('feishu_wake', `飞书批准合并：${card.title}`, `操作人: ${operator}`, card.id, card.board_id);
    }
    return {
      ok: merged.ok,
      statusCode: merged.ok ? 200 : 500,
      cardId: card.id,
      error: merged.error,
      toast: merged.ok
        ? { type: 'success', content: `「${card.title}」已合并回 main` }
        : { type: 'error', content: `合并失败: ${merged.error}` },
    };
  }

  return {
    ok: false,
    statusCode: 400,
    cardId: card.id,
    error: `不支持的飞书卡片动作: ${action || '(empty)'}`,
    toast: { type: 'warning', content: `未知动作: ${action || '空'}` },
  };
}
