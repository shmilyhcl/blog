/**
 * Readiness Gate (就绪门) — the "proactive but never blind" principle:
 * before the kickoff pipeline decomposes/dispatches a todo, ONE batched LLM
 * call per run judges whether each card has enough implementation context
 * (what to build, where, constraints, how to verify). Cards judged unclear
 * are parked as `clarify_state='waiting'` with concrete questions written to
 * the card comment feed — the user answers wherever convenient, context
 * accumulates in comments, and the NEXT kickoff (or a manual recheck)
 * re-judges with the full history. Waiting cards are never dispatched.
 *
 * Fail-open by design: if the gate's own LLM call fails, the run proceeds
 * unchanged (the decomposition call would fail anyway, and the note is
 * recorded) — the gate must never become a new single point of failure.
 */
import { Type } from '@google/genai';
import { getCard, updateCard, addCardComment, listCardComments, addFleetEvent } from '../db/sqlite';
import { callUnifiedLlm, extractJsonFromLlm, selectModelForTask } from '../llm';
import type { Card } from '../types';

export interface ReadinessAssessment {
  cardId: string;
  ready: boolean;
  /** What context is missing (short phrases). */
  missing: string[];
  /** Concrete, answerable questions for the user (≤3). */
  questions: string[];
}

interface AssessInput {
  id: string;
  title: string;
  description?: string | null;
  tags?: string[];
  /** Recent comment feed — the accumulating context channel. */
  comments?: string[];
}

const ASSESS_PROMPT_MARKER = '就绪门';

/**
 * Judge a batch of cards in ONE LLM call. Returns per-card verdicts; cards
 * not mentioned in the (malformed/missing) reply are treated as ready
 * (fail-open). Never throws.
 */
export async function assessCardsReadiness(
  cards: AssessInput[],
  projectContext?: string
): Promise<Map<string, ReadinessAssessment>> {
  const out = new Map<string, ReadinessAssessment>();
  if (cards.length === 0) return out;

  const cardBlocks = cards.map(c => {
    const comments = (c.comments || []).slice(-4).map(s => `    - 评论: ${String(s).slice(0, 240)}`).join('\n');
    return [
      `  [${c.id}] 标题：${c.title}`,
      `    描述：${(c.description || '（无）').slice(0, 500)}`,
      `    标签：${(c.tags || []).join('、') || '（无）'}`,
      comments || '    （暂无补充评论）',
    ].join('\n');
  }).join('\n');

  const contextSection = projectContext
    ? `\n当前项目知识库与工程上下文：\n${projectContext.slice(0, 1500)}\n`
    : '';

  const prompt = `【${ASSESS_PROMPT_MARKER}·批量上下文充分性评估】
你是研发总管的就绪评估员。对下列每张待办卡片判断：以当前项目知识库和任务信息，一名有经验的工程师能否直接自主开工实施？
${contextSection}
判断原则（自主优先、超纲才问）：
1. 如果是现有项目上的**功能调整、UI/样式优化、新增常规功能**，且需求目标清楚、在项目已有技术栈与知识库范围内可以推导实现，**一律判为 ready: true**（不要因为没写具体文件名或细节而阻塞）。
2. 仅当遇到以下情况时才判为「不清晰 (ready: false)」：
   - **业务逻辑复杂且超出当前项目知识库范围**（如涉及复杂的业务规则、计费/权限边界、多方状态机，且描述未说明）；
   - **缺少无法推导的关键外部依赖/凭据**（如第三方 API 密钥、未知业务域名/数据源）；
   - **目标本身为空话/完全无法理解要做什么**。

注意：卡片评论区的补充内容是上下文的一部分，优先采信。问题必须具体、可回答（≤3 条，直接问缺口本身，不要问空话）。

卡片列表：
${cardBlocks}

只输出 JSON：
{"assessments":[{"cardId":"...","ready":true|false,"missing":["缺什么"],"questions":["具体问题"]}]}
ready 的卡片 questions 留空数组。`;

  try {
    const raw = await callUnifiedLlm({
      systemInstruction: '你是严格但务实的研发就绪评估员：目标是不让 Agent 盲目开工，同时不拿空问题打扰用户。',
      prompt,
      model: selectModelForTask('review'),
      schema: {
        type: Type.OBJECT,
        properties: {
          assessments: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                cardId: { type: Type.STRING },
                ready: { type: Type.BOOLEAN },
                missing: { type: Type.ARRAY, items: { type: Type.STRING } },
                questions: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['cardId', 'ready'],
            },
          },
        },
        required: ['assessments'],
      },
    });
    const parsed = extractJsonFromLlm(raw, { assessments: [] }, 'assessCardsReadiness');
    for (const a of (Array.isArray((parsed as any).assessments) ? (parsed as any).assessments : [])) {
      if (!a?.cardId) continue;
      out.set(String(a.cardId), {
        cardId: String(a.cardId),
        ready: a.ready !== false,
        missing: Array.isArray(a.missing) ? a.missing.map(String).slice(0, 4) : [],
        questions: Array.isArray(a.questions) ? a.questions.map(String).filter(Boolean).slice(0, 3) : [],
      });
    }
  } catch { /* fail-open: caller proceeds, note recorded upstream */ }
  return out;
}

function questionsChanged(oldQ: string[] | null | undefined, newQ: string[]): boolean {
  const o = (oldQ || []).join('\n');
  return o !== newQ.join('\n');
}

/**
 * Apply a "not ready" verdict: park the card as waiting, persist the
 * questions, and (only on a NEW/changed waiting state — 通知纪律) drop a
 * comment so the question feed travels with the card.
 */
export function applyClarifyWaiting(card: Card, assessment: ReadinessAssessment): { newlyWaiting: boolean } {
  const prev = (card.clarify_questions || []) as string[];
  const newlyWaiting = card.clarify_state !== 'waiting' || questionsChanged(prev, assessment.questions);
  updateCard(card.id, {
    clarify_state: 'waiting',
    clarify_questions: assessment.questions,
    agent_status: 'idle',
    agent_summary: `🟡 等待澄清（缺：${assessment.missing.join('、').slice(0, 120) || '实施上下文'}）——补充后可重新评估`,
  });
  if (newlyWaiting) {
    try { addFleetEvent('clarify_wait', `等待澄清：${card.title}`, assessment.missing.join('、') || '上下文不足', card.id, card.board_id); } catch { /* best effort */ }
  }
  if (newlyWaiting && assessment.questions.length > 0) {
    try {
      addCardComment(
        card.id,
        '开发助手',
        `🟡 暂不派发：实施上下文不足（${assessment.missing.join('、') || '待明确'}）。\n需要你补充：\n${assessment.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n—— 在本卡片评论区回复即可，之后点「重新评估上下文」或下次启动流水会自动复核。`,
        'system'
      );
    } catch { /* best effort */ }
  }
  return { newlyWaiting };
}

/** Clear the waiting state once a card is judged ready. */
export function applyClarifyCleared(cardId: string, boardId?: string): void {
  try { addFleetEvent('clarify_cleared', '上下文已充分，解除等待', undefined, cardId, boardId); } catch { /* best effort */ }
  updateCard(cardId, {
    clarify_state: 'none',
    clarify_questions: null,
    agent_summary: '✅ 上下文已充分，解除等待，可拆分派发',
  });
}

/**
 * Re-judge ONE card with its full comment history (manual recheck button /
 * endpoint). Returns the verdict and the refreshed card.
 */
export async function recheckCardReadiness(boardId: string, cardId: string): Promise<{
  assessment: ReadinessAssessment | null;
  card: Card | undefined;
}> {
  const card = getCard(cardId);
  if (!card || card.board_id !== boardId) throw new Error('card not found');
  const comments = listCardComments(cardId)
    .slice(-6)
    .map((c: any) => `${c.author}: ${String(c.content || '').slice(0, 240)}`);
  const map = await assessCardsReadiness([{
    id: card.id,
    title: card.title,
    description: card.description,
    tags: card.tags,
    comments,
  }]);
  const assessment = map.get(card.id) || null; // null = gate unavailable → fail-open, state unchanged
  if (assessment) {
    if (assessment.ready) {
      applyClarifyCleared(card.id);
    } else {
      applyClarifyWaiting(card, assessment);
    }
  }
  return { assessment, card: getCard(cardId) };
}
