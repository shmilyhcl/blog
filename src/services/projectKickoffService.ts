/**
 * Project Kickoff Pipeline (K0 项目启动流水) — the end-to-end autonomous
 * startup the owner described:
 *
 *   拉取待办（飞书 CLI 任务源） → 开发助手逐个拆分（单卡拆解 / 多角色 DAG，
 *   含 Sprint 归置）→ 调用项目 Worker 派发（仅本项目启用节点池）→
 *   监督结果（既有 watcher/settle/验收/联调/部署链路接管）→
 *   Sprint 随结算自动更新（全卡 done 即完结）→ 回写飞书待办（结算逐卡回写）
 *   + 本流水自身的汇总推送。
 *
 * Guardrails: sequential decomposition (free-tier ~1 RPM), a per-run cap
 * (`kickoff_max_decompose`, default 5), and the node pool is always scoped
 * to the board's enabled_node_ids ("可能是部分节点" is board-level config).
 */
import { getBoard, getCard, listCards, updateCard, updateCardAgent, getSetting, listCardComments, addFleetEvent, checkCardDependencies, listAgentNodes } from '../db/sqlite';
import { syncAllBoardSources } from '../integrations/taskSources';
import { decomposeCard, decomposeCardToSubCards } from '../integrations/pipeline';
import { boardDispatchQueue } from './boardDispatchQueue';
import { ensureActiveSprint } from './sprintService';
import { assessCardsReadiness, applyClarifyWaiting, applyClarifyCleared } from './readinessGate';
import type { Card } from '../types';
import { notifyFeishu } from '../integrations/notify';

/** Cross-end collaboration signals → prefer multi-role DAG decomposition. */
const MULTI_HINT = /(前后端|接口|页面|全栈|系统|平台|功能模块|epic|feature|完整)/i;

export type KickoffMode = 'auto' | 'single' | 'multi';

export interface KickoffItemResult {
  cardId: string;
  title: string;
  mode: KickoffMode;
  subCardIds?: string[];
  dispatchedCardIds?: string[];
  error?: string;
}

export interface KickoffWaitingItem {
  cardId: string;
  title: string;
  missing: string[];
  questions: string[];
  newlyWaiting: boolean;
}

export interface KickoffResult {
  sprintId: string;
  sprintCreated: boolean;
  synced: { totalSources: number; imported: number; updated: number; errors: string[] };
  candidateCount: number;
  decomposedCount: number;
  dispatchedCardIds: string[];
  waitingItems: KickoffWaitingItem[];
  items: KickoffItemResult[];
  notes: string[];
}

/**
 * Run one kickoff pass for a board. Never throws for per-card failures —
 * every item carries its own error; only board-level failures throw.
 */
export async function runProjectKickoff(
  boardId: string,
  opts: { mode?: KickoffMode; maxDecompose?: number } = {}
): Promise<KickoffResult> {
  const board = getBoard(boardId);
  if (!board) throw new Error('board not found');
  const notes: string[] = [];

  // 1. 主动拉取待办（飞书 CLI 等任务源）。失败不阻塞本地待办继续流转。
  let synced: KickoffResult['synced'] = { totalSources: 0, imported: 0, updated: 0, errors: [] };
  try {
    synced = await syncAllBoardSources(boardId);
    notes.push(
      synced.totalSources === 0
        ? '本项目尚未配置外部任务源（可在「数据源」接入飞书 CLI），本轮直接处理本地待办'
        : `已同步 ${synced.totalSources} 个任务源：导入 ${synced.imported}、更新 ${synced.updated}`
    );
    if (synced.errors.length > 0) notes.push(`任务源同步警告: ${synced.errors.join('；')}`);
  } catch (e: any) {
    notes.push(`任务源同步失败（继续处理本地待办）: ${String(e?.message || e).slice(0, 150)}`);
  }

  // 2. Sprint 归置：活跃 Sprint 优先，其次激活最早的 planned，最后新建。
  const sprint = ensureActiveSprint(boardId);

  // 3. 候选 = 未拆分过的待办卡（backlog/todo、空闲、无验收标准、非子卡、
  //    且自身没有子卡——多角色拆过的母卡不再重复拆）。
  const allCards = listCards(boardId);
  const parentIds = new Set(allCards.map(c => (c as any).parent_card_id).filter(Boolean));
  const candidates = allCards.filter(c =>
    ['backlog', 'todo'].includes(c.status)
    && (c.agent_status || 'idle') === 'idle'
    && !(Array.isArray(c.acceptance) && c.acceptance.length > 0)
    && !c.parent_card_id          // sub-cards are managed by their DAG, never re-decomposed
    && !parentIds.has(c.id)       // mother cards that already have sub-cards
  );

  const maxDecompose = Math.max(1, Number(opts.maxDecompose ?? getSetting('kickoff_max_decompose', '5')) || 5);
  const items: KickoffItemResult[] = [];

  // ③½ 就绪门（主动但不盲目）：一次批量 LLM 调用评估全部候选的上下文充分性。
  //    不清晰的卡 → waiting + 问题写卡片评论 + 汇总告知，绝不派发；
  //    上下文随评论渐进积累，下轮流水/重新评估自动复核，ready 后自动继续。
  //    门禁自身失败 → fail-open（原样执行，附注记）。
  const gateAvailable = candidates.length > 0;
  const assessments = gateAvailable
    ? await assessCardsReadiness(candidates.slice(0, maxDecompose).map(c => ({
        id: c.id,
        title: c.title,
        description: c.description,
        tags: c.tags,
        comments: listCardComments(c.id).slice(-4).map((cm: any) => `${cm.author}: ${String(cm.content || '').slice(0, 240)}`),
      })))
    : new Map();
  if (candidates.length > 0 && assessments.size === 0) {
    notes.push('就绪门评估不可用（模型调用失败），本轮跳过门禁按原样执行');
  }

  const waitingItems: KickoffWaitingItem[] = [];
  // 4. 逐卡拆分 + 派发（串行：免费档 ~1 RPM，宁可慢不可连环 429）。
  for (const card of candidates.slice(0, maxDecompose)) {
    if (!card.sprint_id) {
      try { updateCard(card.id, { sprint_id: sprint.id }); } catch { /* best effort */ }
    }

    // Readiness gate verdict — unclear cards park here, never dispatched.
    const verdict = (assessments as Map<string, any>).get(card.id);
    if (verdict && verdict.ready === false) {
      const { newlyWaiting } = applyClarifyWaiting(card as Card, verdict);
      waitingItems.push({
        cardId: card.id,
        title: card.title,
        missing: verdict.missing || [],
        questions: verdict.questions || [],
        newlyWaiting,
      });
      continue;
    }
    // Ready (or gate unavailable): clear any stale waiting state and proceed.
    if (card.clarify_state === 'waiting') {
      try { applyClarifyCleared(card.id, boardId); } catch { /* best effort */ }
    }

    const text = `${card.title} ${(card.tags || []).join(' ')} ${card.description || ''}`;
    const mode: KickoffMode = !opts.mode || opts.mode === 'auto'
      ? (MULTI_HINT.test(text) ? 'multi' : 'single')
      : opts.mode;

    // M-C6+/⑥ 拆解确认闸：设置开启时，拆完不派发——父卡标「拆解待确认」，
    // 飞书发预览，用户在看板卡片「确认拆解并派发」后才进队列（不盲目延伸到拆分质量）。
    const confirmGate = getSetting('kickoff_confirm_decompose', '') === '1';
    try {
      if (mode === 'multi') {
        const r = await decomposeCardToSubCards(boardId, card.id, { autoDispatchReady: !confirmGate });
        if (confirmGate) {
          updateCardAgent(card.id, {
            agent_summary: `🔬 拆解待确认——已生成 ${r.createdCards.length} 张子卡（${r.createdCards.map(c => c.agent_role).join('/')}），确认后自动派发就绪任务`,
          });
          addFleetEvent('kickoff_confirm_gate', `拆解待确认：${card.title}`, `${r.createdCards.length} 张子卡待确认派发`, card.id, boardId);
        }
        items.push({
          cardId: card.id,
          title: card.title,
          mode,
          subCardIds: r.createdCards.map(c => c.id),
          dispatchedCardIds: confirmGate ? [] : r.autoDispatchedCardIds,
        });
      } else {
        await decomposeCard(boardId, card.id);
        if (confirmGate) {
          updateCardAgent(card.id, {
            agent_summary: '🔬 拆解待确认——单卡拆解完成，确认后自动派发',
          });
          addFleetEvent('kickoff_confirm_gate', `拆解待确认：${card.title}`, '单卡拆解完成，待确认派发', card.id, boardId);
          items.push({ cardId: card.id, title: card.title, mode, dispatchedCardIds: [] });
        } else {
          await boardDispatchQueue.enqueueOrDispatch({
            boardId,
            cardId: card.id,
            executor: 'claude',
            nodeId: 'auto',
          });
          items.push({ cardId: card.id, title: card.title, mode, dispatchedCardIds: [card.id] });
        }
      }
    } catch (e: any) {
      items.push({ cardId: card.id, title: card.title, mode, error: String(e?.message || e).slice(0, 200) });
    }
  }

  const dispatchedCardIds = Array.from(new Set(items.flatMap(i => i.dispatchedCardIds || [])));
  const failed = items.filter(i => i.error);
  if (candidates.length > maxDecompose) {
    notes.push(`待拆分待办共 ${candidates.length} 张，本轮上限 ${maxDecompose} 张（kickoff_max_decompose 可调），其余下轮继续`);
  }

  addFleetEvent('kickoff', `启动流水：拆分 ${items.length - failed.length}/${items.length}，派发 ${dispatchedCardIds.length}，等待澄清 ${waitingItems.length}`, notes.join('；').slice(0, 300), undefined, boardId);

  // 5. 汇总推送飞书（结果监督与逐卡回写由既有 watcher/settle 链路接管）。
  const okCount = items.length - failed.length;
  const waitingLines = waitingItems
    .filter(w => w.newlyWaiting)
    .slice(0, 5)
    .map(w => [`**${w.title}**（缺：${w.missing.join('、') || '上下文'}）`, ...(w.questions || []).map(q => `  - ${q}`)]).flat();
  void notifyFeishu(`🚀 项目启动流水：${board.title}`, [
    `**拆分:** ${okCount}/${items.length} 张待办完成拆分${failed.length > 0 ? `（失败 ${failed.length}：${failed.map(f => f.title).join('、')}）` : ''}`,
    `**派发:** ${dispatchedCardIds.length} 张任务已进入 Worker 队列（节点池=本项目启用节点）`,
    ...(waitingItems.length > 0
      ? [`**等待澄清:** ${waitingItems.length} 张上下文不足未派发（累计），其中新进入等待 ${waitingItems.filter(w => w.newlyWaiting).length} 张：`, ...waitingLines]
      : []),
    ...(items.some(i => i.mode !== undefined && !i.dispatchedCardIds?.length && !i.error) && getSetting('kickoff_confirm_decompose', '') === '1'
      ? ['**拆解待确认:** 确认闸开启——到对应卡片详情点「确认拆解并派发」后才开始执行']
      : []),
    `**Sprint:** ${sprint.created ? '新建并激活' : '沿用活跃'} ${sprint.id}`,
    ...notes.map(n => `- ${n}`),
    ...(waitingItems.length > 0 ? ['——在对应卡片评论区补充信息后，将自动复核并继续。'] : []),
  ], { success: failed.length === 0 });

  return {
    sprintId: sprint.id,
    sprintCreated: sprint.created,
    synced,
    candidateCount: candidates.length,
    decomposedCount: items.length - failed.length,
    dispatchedCardIds,
    waitingItems,
    items,
    notes,
  };
}

/**
 * ⑥ 确认拆解：dispatch every ready sub-card of a gated parent (or the card
 * itself when single-card decompose produced no children). Ready = deps all
 * done + still idle in backlog/todo — qa/deploy children stay parked until
 * their DAG unlocks them via advanceDependentCards.
 */
export async function confirmDispatchChildren(boardId: string, cardId: string): Promise<{
  dispatchedCardIds: string[]; pendingCardIds: string[];
}> {
  const parent = getBoard(boardId) ? getCard(cardId) : undefined;
  if (!parent) throw new Error('卡片不存在');

  const all = listCards(boardId);
  const children = all.filter(c => c.parent_card_id === cardId);
  const targets = children.length > 0 ? children : [parent];

  const dispatchedCardIds: string[] = [];
  const pendingCardIds: string[] = [];

  for (const t of targets) {
    if (!['backlog', 'todo'].includes(t.status) || (t.agent_status || 'idle') !== 'idle') continue;
    const dep = checkCardDependencies(t.id);
    if (dep.blocked) { pendingCardIds.push(t.id); continue; }
    let executor = 'claude';
    try {
      const { selectBestNodeForCard } = await import('./agentFleetService');
      const sel = selectBestNodeForCard({ ...t, board_id: boardId }, t.assigned_node_id || 'auto', boardDispatchQueue.getActiveNodeCountsMap());
      executor = sel.node.executor;
    } catch { /* fallback executor */ }
    try {
      await boardDispatchQueue.enqueueOrDispatch({ boardId, cardId: t.id, executor, nodeId: t.assigned_node_id || 'auto' });
      dispatchedCardIds.push(t.id);
    } catch { pendingCardIds.push(t.id); }
  }

  updateCardAgent(cardId, {
    agent_summary: dispatchedCardIds.length > 0
      ? `✅ 拆解已确认：${dispatchedCardIds.length} 张任务派发${pendingCardIds.length > 0 ? `，${pendingCardIds.length} 张等依赖就绪后由 DAG 自动推进` : ''}`
      : `🔬 拆解已确认：就绪任务均被 DAG 依赖挡住（${pendingCardIds.length} 张），将由事件驱动自动推进`,
  });
  addFleetEvent('kickoff_confirmed', `拆解确认：派发 ${dispatchedCardIds.length} 张`, pendingCardIds.length > 0 ? `依赖挡住 ${pendingCardIds.length} 张` : undefined, cardId, boardId);

  return { dispatchedCardIds, pendingCardIds };
}
