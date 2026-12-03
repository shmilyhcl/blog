import express from 'express';
import path from 'path';
import fs from 'fs';
import {
  createBoard, listBoards, updateBoard, deleteBoard, reorderBoards,
  createCard, listCards, getCard, updateCard, deleteCard, bulkUpdateCardsLayout,
  archiveCard, unarchiveCard, trashCard, restoreCard, emptyTrash,
  exportBoardData, importBoardData, checkCardDependencies, bulkUpdateCardsAction,
  createSprint, listSprints, getSprint, updateSprint, deleteSprint,
  activateSprint, completeSprint, getBoardStats,
  createChecklistItem, listChecklistItems, updateChecklistItem, deleteChecklistItem,
  addCronSchedule, getCronSchedules, deleteCronSchedule, listAcceptanceHistory,
  getRun, getLogs, updateCardAgent, addCardComment, getSetting, setSetting,
} from '../db/sqlite';
import { buildTargetGoal, compressTargetGoalIfNeeded, extractErrorMessage } from '../services/boardDispatch';
import { boardDispatchQueue, QueuedDispatchItem } from '../services/boardDispatchQueue';
import { settleDispatchedCard, generateDeliveryReport } from '../integrations/pipeline';
import { pushChecklistToSource, syncAllBoardSources, pushCardUpdateToSource } from '../integrations/taskSources';
import {
  getCardGitDiff, getCurrentBranch, switchOrCreateBranch, gitCommitAndPush, openInEditor,
  getProjectRepoInfo, getProjectFileTree, runProjectGitCommand, ensureGitRepo,
  ensureCardWorktree, removeCardWorktree, listCardWorktrees,
} from '../projectTooling';
import { larkEventEmitter } from '../integrations/larkEventListener';
import {
  startDevServer, stopDevServer, restartDevServer,
  getDevServerStatus, getDevServerLogs, clearDevServerLogs,
  subscribeDevServerLogs, detectAvailableScripts, checkDevServerHealth,
  detectExpectedPort,
} from '../services/devServerService';
import {
  runAiCodeReview, getLatestCodeReviewReport, adoptReviewIssueToChecklist,
} from '../services/codeReviewService';
import { generatePullRequestDetails, createPullRequestViaGh } from '../services/pullRequestService';
import { isRegisteredExecutor, listAgentExecutors } from '../integrations/agentExecutors';
import { selectBestNodeForCard } from '../services/agentFleetService';
import * as contextMemoryShared from '../services/contextMemory';
import { sendLarkCardBroadcast } from '../services/larkBroadcastService';
import { getCardComments, addCommentToCard, removeCardComment } from '../services/larkCommentService';
import { createReleaseApproval, listReleaseApprovals } from '../services/larkApprovalService';
import { notifyFeishu } from '../integrations/notify';

const router = express.Router();

const VALID_AGENT_TYPES = ['claude-developer', 'task-automation', 'story'];

// ─── Dispatch watcher (in-process polling) ─────────────────────────────

const WATCHER_INTERVAL_MS = 2000;
// Safety cap: a run stuck in a non-terminal state (e.g. awaiting_approval)
// would otherwise keep a timer alive forever. 6 hours at 2s per tick.
const WATCHER_MAX_TICKS = 6 * 60 * 60 * (1000 / WATCHER_INTERVAL_MS);

const watchers = new Map<string, NodeJS.Timeout>();

function finishDispatch(runId: string, cardId: string, status: 'completed' | 'failed', summary: string) {
  updateCardAgent(cardId, { agent_status: status, agent_summary: summary });
  // Exception push: watcher-level terminal failures (interrupted run, run
  // deleted, watcher timeout) never reach the settle path, so they would
  // fail silently while the user is away from the board — notify here.
  if (status === 'failed') {
    const card = getCard(cardId);
    if (card) {
      void notifyFeishu(`卡片执行异常终止：${card.title}`, [
        `**卡片:** ${card.title}`,
        `**Run:** ${runId}`,
        `**原因:** ${summary}`,
        '已在看板置为 review，可修复后重新派发。',
      ], { success: false });
    }
  }
  void boardDispatchQueue.notifyDispatchFinished(cardId);
}

function startDispatchWatcher(runId: string, cardId: string) {
  if (watchers.has(runId)) return;
  let ticks = 0;
  const timer = setInterval(() => {
    ticks++;
    const run = getRun(runId);
    if (!run) {
      // Run was deleted — stop watching instead of leaking the timer.
      clearInterval(timer);
      watchers.delete(runId);
      updateCardAgent(cardId, { agent_status: 'failed', agent_summary: '关联的 Agent run 已被删除' });
      void boardDispatchQueue.notifyDispatchFinished(cardId);
      return;
    }
    if (run.status === 'completed' || run.status === 'failed') {
      clearInterval(timer);
      watchers.delete(runId);
      // Acceptance gate + card settlement + external-source push-back.
      // The watcher stays light: settle runs async and never throws.
      void settleDispatchedCard(cardId, runId).finally(() => {
        void boardDispatchQueue.notifyDispatchFinished(cardId);
      });
    } else if (run.status === 'awaiting_approval') {
      const currentCard = getCard(cardId);
      if (currentCard && currentCard.agent_status !== 'awaiting_approval') {
        updateCardAgent(cardId, { agent_status: 'awaiting_approval' });
      }
    } else if (run.status === 'running') {
      const currentCard = getCard(cardId);
      if (currentCard && currentCard.agent_status === 'awaiting_approval') {
        updateCardAgent(cardId, { agent_status: 'running' });
      }
    } else if (run.status === 'interrupted') {
      clearInterval(timer);
      watchers.delete(runId);
      finishDispatch(runId, cardId, 'failed', 'Server 重启或执行被中断，卡片已转为失败状态，可重新派发');
      updateCard(cardId, { status: 'review' });
    } else if (ticks >= WATCHER_MAX_TICKS) {
      clearInterval(timer);
      watchers.delete(runId);
      finishDispatch(runId, cardId, 'failed', `watcher 超时：run 状态停留在 "${run.status}"`);
      updateCard(cardId, { status: 'review' });
    }
  }, WATCHER_INTERVAL_MS);
  timer.unref?.();
  watchers.set(runId, timer);
}

/**
 * Re-arm watchers for cards that were mid-dispatch when the server restarted.
 * The in-memory watcher map dies with the process; without this the cards
 * would stay "running" forever. Call once after initDb().
 */
export function recoverDispatchWatchers() {
  try {
    for (const board of listBoards()) {
      for (const card of listCards(board.id)) {
        if ((card.agent_status === 'running' || card.agent_status === 'awaiting_approval') && card.agent_run_id) {
          const run = getRun(card.agent_run_id);
          if (!run || run.status === 'interrupted' || run.status === 'failed') {
            // Already interrupted by recoverAfterRestart() or run missing — settle immediately without 6h timer!
            finishDispatch(
              card.agent_run_id,
              card.id,
              'failed',
              run ? `Server 重启导致执行中断（原状态: ${run.status}）` : '关联的 Agent run 已丢失'
            );
            updateCard(card.id, { status: 'review' });
          } else if (run.status === 'completed') {
            void settleDispatchedCard(card.id, card.agent_run_id);
          } else {
            // Still active / running
            startDispatchWatcher(card.agent_run_id, card.id);
          }
        }
      }
    }
  } catch (e: any) {
    console.warn('[board] dispatch watcher recovery failed:', e?.message || e);
  }
}

// ─── Boards ────────────────────────────────────────────────────────────────

router.get('/', (_req, res) => {
  const boards = listBoards();
  res.json({ boards });
});

router.post('/', (req, res) => {
  const { title, agent_type, description, working_dir, git_remote_url, enabled_node_ids, role_node_bindings } = req.body || {};
  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'title is required' });
  }
  if (!VALID_AGENT_TYPES.includes(agent_type)) {
    return res.status(400).json({ error: `agent_type must be one of: ${VALID_AGENT_TYPES.join(', ')}` });
  }
  const id = createBoard({ title, agent_type, description, working_dir, git_remote_url, enabled_node_ids, role_node_bindings });
  const boards = listBoards();
  const board = boards.find(b => b.id === id);
  // Auto-initialize default local knowledge base (.knowledge/) for the new project
  import('../services/projectKnowledgeService').then(({ ensureProjectKnowledgeBase }) => {
    void ensureProjectKnowledgeBase(id, working_dir).catch(() => {});
  }).catch(() => {});
  res.status(201).json({ board });
});

router.post('/reorder', (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids must be an array' });
  reorderBoards(ids);
  res.json({ ok: true });
});

router.patch('/:id', async (req, res) => {
  const { title, description, agent_type, working_dir, git_remote_url, layout_mode, enabled_node_ids, role_node_bindings } = req.body || {};
  if (agent_type !== undefined && !VALID_AGENT_TYPES.includes(agent_type)) {
    return res.status(400).json({ error: `agent_type must be one of: ${VALID_AGENT_TYPES.join(', ')}` });
  }
  if (layout_mode !== undefined && !['free', 'columns'].includes(layout_mode)) {
    return res.status(400).json({ error: 'layout_mode must be "free" or "columns"' });
  }
  updateBoard(req.params.id, { title, description, agent_type, working_dir, git_remote_url, layout_mode, enabled_node_ids, role_node_bindings });

  // If git_remote_url is configured, try setting origin in workingDir if it's a git repo
  if (git_remote_url && typeof git_remote_url === 'string' && git_remote_url.trim()) {
    try {
      const targetDir = resolveBoardWorkingDir(req.params.id);
      if (targetDir) {
        const { runProjectGitCommand } = await import('../projectTooling');
        const check = await runProjectGitCommand(targetDir, 'remote get-url origin');
        if (check.success) {
          await runProjectGitCommand(targetDir, `remote set-url origin ${git_remote_url.trim()}`);
        } else {
          await runProjectGitCommand(targetDir, `remote add origin ${git_remote_url.trim()}`);
        }
      }
    } catch { /* best effort */ }
  }

  const boards = listBoards();
  const board = boards.find(b => b.id === req.params.id);
  if (!board) return res.status(404).json({ error: 'Not found' });
  res.json({ board });
});

router.delete('/:id', (req, res) => {
  deleteBoard(req.params.id);
  res.status(204).end();
});

// ─── Board Export & Import ─────────────────────────────────────────────────

router.get('/:id/export', (req, res) => {
  const data = exportBoardData(req.params.id);
  if (!data) return res.status(404).json({ error: 'board not found' });
  const filename = `board-${encodeURIComponent(data.board.title || req.params.id)}-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.json(data);
});

router.post('/import', (req, res) => {
  const { data, title } = req.body || {};
  if (!data || !data.board) {
    return res.status(400).json({ error: 'Invalid import payload: missing data.board' });
  }
  try {
    const result = importBoardData(data, title);
    res.status(201).json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Board import failed' });
  }
});

// ─── Cards ─────────────────────────────────────────────────────────────────

router.get('/:boardId/cards', (req, res) => {
  const isArchived = req.query.archived === 'true';
  const isTrash = req.query.trash === 'true';
  const cards = listCards(req.params.boardId, { archived: isArchived, trash: isTrash });
  res.json({ cards });
});

router.get('/:boardId/cards/:id', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  res.json({ card });
});

router.post('/:boardId/cards/:id/archive', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  archiveCard(req.params.id);
  res.json({ ok: true });
});

router.post('/:boardId/cards/:id/unarchive', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  unarchiveCard(req.params.id);
  res.json({ ok: true });
});

router.post('/:boardId/cards/:id/trash', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  trashCard(req.params.id);
  res.json({ ok: true });
});

router.post('/:boardId/cards/:id/restore', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  restoreCard(req.params.id);
  res.json({ ok: true });
});

router.post('/:boardId/trash/empty', (req, res) => {
  emptyTrash(req.params.boardId);
  res.json({ ok: true });
});

router.delete('/:boardId/cards/:id', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  const permanent = req.query.permanent === 'true' || !!card.deleted_at;
  if (permanent) {
    deleteCard(req.params.id);
  } else {
    trashCard(req.params.id);
  }
  res.status(204).end();
});

router.post('/:boardId/cards', async (req, res) => {
  const {
    title, description, sprint_id, status, due_date, priority, tags,
    depends_on, verify_command, agent_role, assigned_node_id,
    parent_card_id, git_branch, deploy_command, deploy_targets,
  } = req.body || {};
  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'title is required' });
  }
  const id = createCard({
    board_id: req.params.boardId,
    title, description, sprint_id, status, due_date, priority, tags,
    depends_on, verify_command, agent_role, assigned_node_id,
    parent_card_id, git_branch, deploy_command, deploy_targets,
  });

  // Auto-generate & create semantic Git branch when a new task arrives
  if (!git_branch) {
    try {
      const board = listBoards().find(b => b.id === req.params.boardId);
      const { generateSemanticBranchName, ensureCardGitBranch } = await import('../projectTooling');
      const autoBranch = generateSemanticBranchName({ id, title, agent_role, tags });
      if (board?.working_dir || board?.git_remote_url) {
        const targetDir = resolveBoardWorkingDir(req.params.boardId);
        const branchRes = await ensureCardGitBranch(targetDir, { id, title, git_branch: autoBranch, agent_role, tags }, board.git_remote_url);
        if (branchRes.success) {
          updateCard(id, { git_branch: branchRes.branch });
        }
      } else {
        updateCard(id, { git_branch: autoBranch });
      }
    } catch { /* best effort */ }
  }

  const cards = listCards(req.params.boardId);
  const card = cards.find(c => c.id === id);

  // Auto-decompose & start pipeline for new tasks (unless explicitly disabled or sub-card)
  if (req.body?.autoStart !== false && !parent_card_id && (!status || ['backlog', 'todo'].includes(status))) {
    import('../services/projectKickoffService').then(({ runProjectKickoff }) => {
      void runProjectKickoff(req.params.boardId, { mode: 'auto' }).catch(() => {});
    }).catch(() => {});
  }

  res.status(201).json({ card });
});

router.post('/:boardId/cards/bulk-update-layout', (req, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' });
  bulkUpdateCardsLayout(items);
  res.json({ ok: true });
});

router.post('/:boardId/cards/bulk-action', (req, res) => {
  const { cardIds, action, status, sprintId } = req.body || {};
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    return res.status(400).json({ error: 'cardIds array is required' });
  }
  if (!action || typeof action !== 'string') {
    return res.status(400).json({ error: 'action is required' });
  }
  try {
    const result = bulkUpdateCardsAction(req.params.boardId, { cardIds, action: action as any, status, sprintId });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

const CARD_ALLOWED_PATCH_KEYS = new Set([
  'title', 'description', 'sprint_id', 'status', 'priority', 'tags',
  'due_date', 'acceptance', 'acceptance_results', 'verify_command', 'agent_status', 'agent_summary',
  'order_index', 'grid_x', 'grid_y', 'grid_w', 'grid_h', 'external_url', 'depends_on',
  'agent_role', 'assigned_node_id', 'parent_card_id', 'git_branch', 'deploy_command', 'deploy_targets',
  'clarify_state', 'clarify_questions'
]);

router.patch('/:boardId/cards/:id', (req, res) => {
  const rawBody = req.body || {};
  const safePatch: Record<string, any> = {};
  for (const [k, v] of Object.entries(rawBody)) {
    if (CARD_ALLOWED_PATCH_KEYS.has(k)) {
      safePatch[k] = v;
    }
  }
  updateCard(req.params.id, safePatch);
  const cards = listCards(req.params.boardId);
  const card = cards.find(c => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: 'Not found' });
  if (req.body?.status === 'done') {
    // When a card is marked done (e.g., manual sign-off or drag to Done),
    // auto-check any remaining unchecked checklist items so checklist progress matches status.
    try {
      const pendingItems = listChecklistItems(card.id).filter((i: any) => !i.done);
      for (const item of pendingItems) {
        updateChecklistItem(item.id, { done: 1 });
      }
      if (pendingItems.length > 0 && card.source && card.source !== 'local') {
        void pushChecklistToSource(card.id).catch(() => {});
      }
    } catch { /* best effort */ }
    void (async () => {
      try {
        const { advanceDependentCards } = await import('../integrations/pipeline');
        await advanceDependentCards(req.params.boardId, card.id);
      } catch { /* best effort */ }
    })();
  }
  if (req.body?.status && card.source && card.source !== 'local') {
    void (async () => {
      try {
        const { generateDeliveryReport } = await import('../integrations/pipeline');
        const { pushCardUpdateToSource } = await import('../integrations/taskSources');
        const delivery = await generateDeliveryReport(card.id);
        await pushCardUpdateToSource({
          ...card,
          commitSha: delivery.commitSha,
          checklistSummary: delivery.checklistSummary,
          acceptanceSummary: delivery.acceptanceSummary,
          report: delivery.report,
          agent_summary: card.agent_summary || (req.body.status === 'done' ? '任务已在看板标记为完成 (Done)' : undefined),
        });
      } catch {
        const { pushCardUpdateToSource } = await import('../integrations/taskSources');
        void pushCardUpdateToSource(card);
      }
    })();
  }
  res.json({ card });
});

router.delete('/:boardId/cards/:id', (req, res) => {
  deleteCard(req.params.id);
  res.status(204).end();
});

// ─── Sprints ─────────────────────────────────────────────────────────────

router.get('/:boardId/sprints', (req, res) => {
  const sprints = listSprints(req.params.boardId);
  res.json({ sprints });
});

router.post('/:boardId/sprints', (req, res) => {
  const { title, start_date, end_date, goal } = req.body || {};
  const id = createSprint({
    board_id: req.params.boardId, title, start_date, end_date, goal,
  });
  const sprint = getSprint(id);
  res.status(201).json({ sprint });
});

router.patch('/:boardId/sprints/:id', (req, res) => {
  const existing = getSprint(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  updateSprint(req.params.id, req.body || {});
  const sprint = getSprint(req.params.id);
  res.json({ sprint });
});

router.delete('/:boardId/sprints/:id', (req, res) => {
  deleteSprint(req.params.id);
  res.status(204).end();
});

router.post('/:boardId/sprints/:id/activate', (req, res) => {
  try {
    activateSprint(req.params.id);
    const sprint = getSprint(req.params.id);
    res.json({ sprint });
  } catch (e: any) {
    res.status(404).json({ error: e.message });
  }
});

router.post('/:boardId/sprints/:id/complete', (req, res) => {
  const existing = getSprint(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  completeSprint(req.params.id);
  const sprint = getSprint(req.params.id);

  // Send sprint completed notification
  try {
    const stats = getBoardStats(req.params.boardId);
    const sprintStat = stats.sprints?.find((s: any) => s.id === req.params.id);
    const total = sprintStat?.total ?? 0;
    const done = sprintStat?.done ?? 0;
    void notifyFeishu(`迭代已收官完成：${sprint.title || 'Sprint'}`, [
      `**迭代目标:** ${sprint.goal || '无'}`,
      `**交付完成度:** ${total > 0 ? Math.round((done / total) * 100) : 100}% (${done}/${total} 张卡片完成)`,
      '所有成果已在看板沉淀，可开始复盘。',
    ], { success: true });
  } catch {}

  res.json({ sprint });
});

// ─── Daily Digest & Stats ───────────────────────────────────────────────

router.post('/:boardId/daily-digest', async (req, res) => {
  // Shared with the scheduled digest (dailyDigestService) so manual push and
  // the morning tick produce identical lines.
  const { sendBoardDailyDigest } = await import('../services/dailyDigestService');
  const result = await sendBoardDailyDigest(req.params.boardId);
  if (!result.ok && result.reason === 'board not found') {
    return res.status(404).json({ error: 'board not found' });
  }
  if (!result.ok) return res.status(500).json({ error: result.reason });
  res.json({ ok: true, sent: result.sent, stats: result.stats });
});

router.get('/:boardId/stats', (req, res) => {
  const stats = getBoardStats(req.params.boardId);
  res.json({ stats });
});

// ─── Card Checklist ─────────────────────────────────────────────────────

router.get('/:boardId/cards/:cardId/checklist', (req, res) => {
  const items = listChecklistItems(req.params.cardId);
  res.json({ items });
});

router.post('/:boardId/cards/:cardId/checklist', (req, res) => {
  const { title, done, sort_index } = req.body || {};
  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'title is required' });
  }
  const id = createChecklistItem({ card_id: req.params.cardId, title, done, sort_index });
  const items = listChecklistItems(req.params.cardId);
  const item = items.find(i => i.id === id);
  res.status(201).json({ item });
});

router.patch('/:boardId/cards/:cardId/checklist/:itemId', (req, res) => {
  const existing = listChecklistItems(req.params.cardId).find((i: any) => i.id === req.params.itemId);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  updateChecklistItem(req.params.itemId, req.body || {});
  const items = listChecklistItems(req.params.cardId);
  const item = items.find((i: any) => i.id === req.params.itemId);
  res.json({ item });
});

router.delete('/:boardId/cards/:cardId/checklist/:itemId', (req, res) => {
  deleteChecklistItem(req.params.itemId);
  res.status(204).end();
});

// ─── Card → Agent Dispatch & Concurrency Queue ─────────────────────────────

async function executeCardDispatch(item: QueuedDispatchItem): Promise<{
  runId: string;
  executor: string;
  nodeId?: string;
  nodeName?: string;
  routingReason?: string;
  failoverFrom?: string;
}> {
  const boards = listBoards();
  const board = boards.find(b => b.id === item.boardId);
  if (!board) throw new Error('board not found');
  const card = getCard(item.cardId);
  if (!card) throw new Error('card not found');

  // Collect upstream branches from dependent cards (for QA / integration merging)
  const upstreamBranches: Array<{ title: string; branch: string }> = [];
  if (Array.isArray(card.depends_on) && card.depends_on.length > 0) {
    for (const depId of card.depends_on) {
      const depCard = getCard(depId);
      if (depCard?.git_branch) {
        upstreamBranches.push({ title: depCard.title, branch: depCard.git_branch });
      }
    }
  }

  const checklist = listChecklistItems(card.id);

  // Working directory: explicit item override → board's project dir → the
  // agent-projects sandbox root (must exist before integration merging).
  const assetsRoot = process.env.ASSETS_DIR
    ? path.resolve(process.env.ASSETS_DIR)
    : path.resolve(process.cwd(), 'agent-projects');
  const workingDir = item.workingDir || board.working_dir || assetsRoot;

  // Auto-create a semantic Git branch when a task starts without a branch
  if (!card.git_branch && workingDir) {
    try {
      const { ensureCardGitBranch } = await import('../projectTooling');
      const branchRes = await ensureCardGitBranch(workingDir, card, (board as any).git_remote_url);
      if (branchRes.success && branchRes.branch) {
        updateCard(card.id, { git_branch: branchRes.branch });
        card.git_branch = branchRes.branch;
      }
    } catch { /* best effort — never block dispatch */ }
  }

  // Memory injection (L3 user rules + L2 project ledgers) and L1 task memory
  // read back from the card branch (resume/failover continuation). All
  // best-effort — a missing memory layer never blocks dispatch.
  let memoryBlock: string | null = null;
  let taskContext: string | null = null;
  const spill: Array<{ label: string; content: string }> = [];
  try {
    if (workingDir && getSetting('auto_deep_analyze_on_first_change', '1') !== '0') {
      const { hasDeepProjectAnalysis, runDeepProjectAnalysis } = await import('../services/projectKnowledgeService');
      if (!hasDeepProjectAnalysis(workingDir)) {
        const deepRes = await runDeepProjectAnalysis(board.id, { workingDir, timeoutMs: 22000 });
        if (deepRes.ok && !deepRes.skipped) {
          addCardComment(
            card.id,
            '开发助手',
            `🔍 首次变更前已由 ${deepRes.analyst || '架构分析 Agent'} 完成项目上下文深度分析，并写入 .knowledge/`,
            'system'
          );
        }
      }
    }
    const cm = await import('../services/contextMemory');
    const proj = cm.readProjectMemory(workingDir);
    const { readProjectKnowledgeSummary } = await import('../services/projectKnowledgeService');
    const kbSummary = readProjectKnowledgeSummary(workingDir);
    const injectedMem = cm.formatMemoryInjection({
      user: cm.getUserMemory(),
      decisions: proj.decisions,
      lessons: proj.lessons,
      skillsIndex: proj.skillsIndex,
    });
    memoryBlock = [injectedMem, kbSummary].filter(Boolean).join('\n\n') || null;
  } catch { /* memory layer optional */ }
  if (card.git_branch && workingDir) {
    try {
      const cm = await import('../services/contextMemory');
      taskContext = await cm.readTaskContextFromBranch(workingDir, card.git_branch);
    } catch { /* best effort */ }
  }

  // Cold-start enrichment: when a fresh Agent starts on a card/project with sparse
  // local context (< 600 chars memory & no prior task-context), feed top-3 hits from
  // the external/global knowledge base so it doesn't start blind.
  if ((!memoryBlock || memoryBlock.length < 600) && !taskContext) {
    try {
      const { queryExternalKnowledge, formatKnowledgeBlock } = await import('../integrations/externalKnowledge');
      const kbQuery = `${card.title}\n${card.description || ''}`.trim().slice(0, 600);
      const kb = await Promise.race([
        queryExternalKnowledge(kbQuery, 3),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);
      if (kb) {
        const kbBlock = formatKnowledgeBlock(kb);
        if (kbBlock && kbBlock.trim()) {
          memoryBlock = [memoryBlock, `【知识库冷启动上下文（项目前情稀疏，自动检索注入）】\n${kbBlock.trim()}`]
            .filter(Boolean)
            .join('\n\n');
        }
      }
    } catch { /* best effort — never block dispatch */ }
  }

  // Super-Agent Integration Orchestrator: merging upstream feature branches
  // into the integration branch is deterministic git work done in CODE before
  // the QA/Deploy agent starts. Conflicts block dispatch and surface for a
  // human / architect node — the model never improvises merge strategy.
  let integrationNote: string | null = null;
  if (upstreamBranches.length > 0 && workingDir && (card.agent_role === 'qa' || card.agent_role === 'deploy')) {
    const { prepareIntegrationBranch } = await import('../services/integrationOrchestrator');
    const mergeOutcome = await prepareIntegrationBranch(card, workingDir, upstreamBranches);
    if (!mergeOutcome.ok) {
      updateCardAgent(card.id, {
        agent_status: 'failed',
        agent_summary: `🚦 联调编排拦截：${mergeOutcome.notes}`,
      });
      updateCard(card.id, { status: 'review' });
      void (async () => {
        try {
          const { notifyFeishu } = await import('../integrations/notify');
          await notifyFeishu(`联调合并冲突，已拦截派发：${card.title}`, [
            `**卡片:** ${card.title}`,
            `**冲突分支:** ${mergeOutcome.conflictBranch || '(未知)'}`,
            `**说明:** ${mergeOutcome.notes}`,
            '请在工作目录解决冲突后重新派发。',
          ], { success: false });
        } catch { /* best effort */ }
      })();
      throw new Error(`联调分支合并失败，已拦截派发：${mergeOutcome.notes}`);
    }
    integrationNote = mergeOutcome.notes;
  }

  const rawTargetGoal = buildTargetGoal({
    ...card,
    checklist,
    upstream_branches: upstreamBranches.length > 0 ? upstreamBranches : null,
    integration_note: integrationNote,
    memory_block: memoryBlock,
    task_context: taskContext,
  }, (label, content) => {
    // M-C3 spill: overflow content lands on the card comment feed so nothing
    // is silently lost; the prompt keeps a truncation marker pointing here.
    spill.push({ label, content });
  });

  const compressThreshold = Number(getSetting('dispatch_compress_threshold', '7500'));
  const compressRes = await compressTargetGoalIfNeeded(rawTargetGoal, {
    thresholdChars: Number.isFinite(compressThreshold) ? compressThreshold : 7500,
  });
  const targetGoal = compressRes.goal;
  if (compressRes.compressed) {
    try {
      const savedPct = Math.round((1 - compressRes.finalChars / compressRes.originalChars) * 100);
      addCardComment(
        card.id,
        '开发助手',
        `🗜️ 派发前上下文压缩：${compressRes.originalChars} → ${compressRes.finalChars} 字符（压缩 ${savedPct}%）`,
        'system'
      );
    } catch { /* best effort */ }
  }

  if (spill.length > 0) {
    try {
      addCardComment(
        card.id,
        '开发助手',
        `📎 派发上下文外置（超预算段）：\n${spill.map(s => `【${s.label}】\n${s.content.slice(0, 3000)}`).join('\n\n———\n\n')}`,
        'system'
      );
    } catch { /* best effort */ }
  }

  // Resolve AgentNode when nodeId is requested or card has assigned_node_id / agent_role
  let selectedNodeId: string | undefined;
  let selectedNodeName: string | undefined;
  let routingReason: string | undefined;
  let failoverFrom: string | undefined;
  let resolvedExecutor = isRegisteredExecutor(item.executor) ? item.executor : 'claude';

  const requestedNodeId = item.nodeId || card.assigned_node_id;
  if (requestedNodeId || card.agent_role) {
    const activeMap = boardDispatchQueue.getActiveNodeCountsMap();
    // Exclude this card itself if already counted
    const selection = selectBestNodeForCard(card, requestedNodeId || 'auto', activeMap, { workingDir });
    selectedNodeId = selection.node.id;
    selectedNodeName = selection.node.name;
    routingReason = selection.reason;
    failoverFrom = selection.failoverFrom;
    if (!item.executor || item.executor === 'auto' || requestedNodeId) {
      resolvedExecutor = isRegisteredExecutor(selection.node.executor) ? selection.node.executor : 'claude';
    }
  }

  const port = Number(process.env.PORT) || 3000;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.AUTH_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.AUTH_TOKEN}`;
  }

  // Local claude executor should run real Claude Code CLI (`claude-real`) whenever installed,
  // instead of silently degrading into single-step `simulated` MCP mode.
  const localClaudeAvailable =
    resolvedExecutor === 'claude' &&
    listAgentExecutors().some(e => e.id === 'claude' && e.available);
  let hasExistingProjectFiles = false;
  try {
    if (workingDir && fs.existsSync(workingDir)) {
      hasExistingProjectFiles = fs.readdirSync(workingDir).some(f => !f.startsWith('.'));
    }
  } catch { /* ignore */ }

  const r = await fetch(`http://127.0.0.1:${port}/api/agent/runs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      agentType: board.agent_type,
      ...(localClaudeAvailable ? { agentMode: 'claude-real' } : {}),
      ...(hasExistingProjectFiles ? { existingProject: true } : {}),
      targetGoal,
      executor: resolvedExecutor,
      workingDir,
      cardId: card.id,
      maxTokens: 2_000_000,
      maxChats: 30,
      maxTime: 1800,
      ...(selectedNodeId ? { nodeId: selectedNodeId } : {}),
      ...(card.git_branch ? { gitBranch: card.git_branch } : {}),
      ...(card.deploy_command ? { deployCommand: card.deploy_command } : {}),
    }),
  });
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`agent run start failed: ${text}`);
  }
  const data = await r.json();
  const runId = data?.id ?? data?.run?.id;
  if (!runId) {
    throw new Error('agent run start failed: upstream response missing run id');
  }

  updateCardAgent(card.id, {
    agent_run_id: runId,
    agent_status: 'running',
    agent_summary: routingReason || null,
  });
  updateCard(card.id, {
    status: 'in_progress',
    ...(selectedNodeId ? { assigned_node_id: selectedNodeId } : {}),
  });
  startDispatchWatcher(runId, card.id);

  return {
    runId,
    executor: resolvedExecutor,
    nodeId: selectedNodeId,
    nodeName: selectedNodeName,
    routingReason,
    failoverFrom,
  };
}

boardDispatchQueue.setExecutor(executeCardDispatch);

router.get('/dispatch-queue', (req, res) => {
  res.json({
    activeCount: boardDispatchQueue.getActiveCount(),
    activeNodeCounts: boardDispatchQueue.getActiveNodeCounts(),
    maxConcurrency: boardDispatchQueue.getMaxConcurrency(),
    dailyBudgetUsd: boardDispatchQueue.getDailyBudgetUsd(),
    queue: boardDispatchQueue.getQueue(),
  });
});

router.post('/:boardId/cards/:id/cancel-queue', (req, res) => {
  const success = boardDispatchQueue.cancelQueue(req.params.id);
  if (!success) {
    return res.status(400).json({ error: 'Card is not in the dispatch queue' });
  }
  res.json({ ok: true });
});

router.get('/:boardId/cards/:id/dependencies', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  const status = checkCardDependencies(req.params.id);
  res.json(status);
});

router.post('/:boardId/cards/:id/dispatch', async (req, res) => {
  const boards = listBoards();
  const board = boards.find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }

  // B2: Check card dependencies before dispatching
  const depCheck = checkCardDependencies(card.id);
  if (depCheck.blocked) {
    const blockers = depCheck.blockingCards.map(b => `【${b.title}】(${b.status})`).join('、');
    return res.status(409).json({
      error: `卡片依赖未达成，无法派发。未完成的前置卡片: ${blockers}`,
      blockingCards: depCheck.blockingCards,
    });
  }

  // Executor: optional body param; defaults to 'claude' (deep pipeline).
  const executor = isRegisteredExecutor(String(req.body?.executor || '')) ? req.body.executor : 'claude';
  const nodeId = typeof req.body?.nodeId === 'string' && req.body.nodeId.trim()
    ? req.body.nodeId.trim()
    : undefined;

  // Working directory: explicit body override → board's project dir → the
  // agent-projects sandbox root. Never leave it undefined: without a dir the
  // spawned agent would run inside the orchestrator's own repository.
  const assetsRoot = process.env.ASSETS_DIR
    ? path.resolve(process.env.ASSETS_DIR)
    : path.resolve(process.cwd(), 'agent-projects');
  const workingDir = req.body?.workingDir || board.working_dir || assetsRoot;

  try {
    const outcome = await boardDispatchQueue.enqueueOrDispatch({
      boardId: req.params.boardId,
      cardId: req.params.id,
      executor,
      nodeId,
      workingDir,
    });
    res.json(outcome);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// B3: Resume an interrupted or failed card execution
router.post('/:boardId/cards/:id/resume', async (req, res) => {
  const boards = listBoards();
  const board = boards.find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }

  // Must not be currently active
  if (card.agent_status === 'running') {
    return res.status(400).json({ error: 'Card is already running' });
  }

  // B2: Check card dependencies before resuming
  const depCheck = checkCardDependencies(card.id);
  if (depCheck.blocked) {
    const blockers = depCheck.blockingCards.map(b => `【${b.title}】(${b.status})`).join('、');
    return res.status(409).json({
      error: `卡片依赖未达成，无法恢复派发。未完成的前置卡片: ${blockers}`,
      blockingCards: depCheck.blockingCards,
    });
  }

  const executor = isRegisteredExecutor(String(req.body?.executor || '')) ? req.body.executor : 'claude';
  const nodeId = typeof req.body?.nodeId === 'string' && req.body.nodeId.trim()
    ? req.body.nodeId.trim()
    : undefined;
  const assetsRoot = process.env.ASSETS_DIR
    ? path.resolve(process.env.ASSETS_DIR)
    : path.resolve(process.cwd(), 'agent-projects');
  const workingDir = req.body?.workingDir || board.working_dir || assetsRoot;

  try {
    // Re-dispatch with existing context preserved
    const outcome = await boardDispatchQueue.enqueueOrDispatch({
      boardId: req.params.boardId,
      cardId: req.params.id,
      executor,
      nodeId,
      workingDir,
    });
    res.json({ ...outcome, resumed: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// D2: Inbound Webhook for automated card creation (GitHub / CI alerts / Generic)
router.post('/:boardId/inbound-webhook', (req, res) => {
  const boards = listBoards();
  const board = boards.find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });

  let title = '';
  let description = '';
  let source = 'webhook';
  let externalRef: string | null = null;
  let externalUrl: string | null = null;
  let tags: string[] = ['webhook'];

  // 1. Detect GitHub Issues Webhook
  if (req.headers['x-github-event'] === 'issues' && req.body?.issue) {
    const issue = req.body.issue;
    title = issue.title;
    description = issue.body || '';
    source = 'github';
    externalRef = String(issue.number);
    externalUrl = issue.html_url;
    tags = ['github', ...(issue.labels || []).map((l: any) => l.name)];
  } else if (req.body?.alert) {
    // 2. Monitoring / CI Alert Webhook
    title = req.body.alert;
    description = req.body.message || '';
    source = 'ci-alert';
    externalUrl = req.body.url || null;
    tags = ['alert', 'ci'];
  } else {
    // 3. Generic JSON Payload
    title = req.body?.title;
    description = req.body?.description || '';
    source = req.body?.source || 'webhook';
    externalRef = req.body?.external_ref || null;
    externalUrl = req.body?.external_url || null;
    tags = Array.isArray(req.body?.tags) ? req.body.tags : ['webhook'];
  }

  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'Missing required card title in webhook payload' });
  }

  const cardId = createCard({
    board_id: req.params.boardId,
    title,
    description,
    status: 'backlog',
    tags,
    source,
    external_ref: externalRef,
    external_url: externalUrl,
  });

  const card = getCard(cardId);
  res.status(201).json({ message: 'Card successfully created via inbound webhook', card });
});

router.post('/:boardId/cards/:id/schedule', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  const { scheduleName, cronExpr } = req.body || {};
  const schedule = {
    id: Math.random().toString(36).substring(2, 9),
    scheduleName: scheduleName || `定时派发: ${card.title}`,
    cronExpr: cronExpr || '0 0 * * *',
    targetTask: `定时自动派发卡片【${card.title}】`,
    lastRun: null,
    isActive: true,
    maxItems: 9999,
    workingDir: null,
    board_id: req.params.boardId,
    card_id: req.params.id,
  };
  addCronSchedule(schedule);
  res.status(201).json({ schedule });
});

router.get('/:boardId/cards/:id/schedules', (req, res) => {
  const schedules = getCronSchedules().filter(s => s.card_id === req.params.id);
  res.json({ schedules });
});

// ─── Card decompose (todo checklist + acceptance criteria via LLM) ───────

router.post('/:boardId/cards/:id/decompose', async (req, res) => {
  try {
    const { decomposeCard } = await import('../integrations/pipeline');
    const result = await decomposeCard(req.params.boardId, req.params.id);
    const card = getCard(req.params.id);
    res.json({ ...result, card });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || '拆解失败' });
  }
});

// ─── Super-Agent Multi-Role Sub-Card Decomposition (FE/BE/QA/Deploy DAG) ──

router.post('/:boardId/cards/:id/decompose-multi', async (req, res) => {
  try {
    const { decomposeCardToSubCards } = await import('../integrations/pipeline');
    const autoDispatchReady = !!req.body?.autoDispatchReady;
    const includeDeploy = req.body?.includeDeploy !== false;
    const result = await decomposeCardToSubCards(req.params.boardId, req.params.id, {
      autoDispatchReady,
      includeDeploy,
    });
    const parentCard = getCard(req.params.id);
    res.json({ ok: true, ...result, parentCard });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '多角色协同拆解失败' });
  }
});

// ─── External Sources Batch Sync ─────────────────────────────────────────

router.post('/:boardId/sources/sync-all', async (req, res) => {
  try {
    const result = await syncAllBoardSources(req.params.boardId);
    // Automatically decompose & process newly synced tasks in the background
    if (result && (result.imported > 0 || result.updated > 0)) {
      import('../services/projectKickoffService').then(({ runProjectKickoff }) => {
        void runProjectKickoff(req.params.boardId, { mode: 'auto' }).catch(() => {});
      }).catch(() => {});
    }
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e?.message || '一键同步失败' });
  }
});

// ─── Card Dev Items & Delivery Report Writeback ──────────────────────────

router.post('/:boardId/cards/:id/writeback-checklist', async (req, res) => {
  try {
    const result = await pushChecklistToSource(req.params.id);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '回写待办事项失败' });
  }
});

router.get('/:boardId/cards/:id/delivery-report', async (req, res) => {
  try {
    const data = await generateDeliveryReport(req.params.id);
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e?.message || '获取交付报告失败' });
  }
});

router.get('/:boardId/cards/:id/acceptance-history', (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  const history = listAcceptanceHistory(req.params.id);
  res.json({ history });
});

router.post('/:boardId/cards/:id/writeback-report', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const delivery = await generateDeliveryReport(card.id);
    const ok = await pushCardUpdateToSource({
      ...card,
      commitSha: delivery.commitSha,
      checklistSummary: delivery.checklistSummary,
      acceptanceSummary: delivery.acceptanceSummary,
      report: delivery.report,
    });
    res.json({ ok, report: delivery.report });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '回写结项报告失败' });
  }
});

function resolveCardWorkingDir(card: any, boardId: string): string {
  if (card.execution_target?.cwd) return card.execution_target.cwd;
  if (card.run_working_dir) return card.run_working_dir;
  if (card.agent_run_id) {
    try {
      const run = getRun(card.agent_run_id);
      if (run?.workingDir) return run.workingDir;
    } catch { /* ignore */ }
  }
  const board = listBoards().find(b => b.id === boardId);
  if (board?.working_dir) return board.working_dir;
  return process.cwd();
}

// ─── Real-Time Board Events (SSE) ──────────────────────────────────────────

router.get('/:boardId/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const onTaskEvent = (event: any) => {
    res.write(`data: ${JSON.stringify({ type: 'task_event', event, timestamp: new Date().toISOString() })}\n\n`);
  };

  const onBoardSynced = (data: any) => {
    res.write(`data: ${JSON.stringify({ type: 'board_synced', data, timestamp: new Date().toISOString() })}\n\n`);
  };

  larkEventEmitter.on('task_event', onTaskEvent);
  larkEventEmitter.on('board_synced', onBoardSynced);

  res.write(`data: ${JSON.stringify({ type: 'connected', time: new Date().toISOString() })}\n\n`);

  req.on('close', () => {
    larkEventEmitter.off('task_event', onTaskEvent);
    larkEventEmitter.off('board_synced', onBoardSynced);
  });
});

// ─── Card Git Diff Inspection ─────────────────────────────────────────────

router.get('/:boardId/cards/:id/git-diff', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const data = await getCardGitDiff(workingDir, (card as any).commit_sha || undefined);
    res.json({ ok: true, ...data, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取代码变更失败' });
  }
});

// ─── Card Git Branch Management ───────────────────────────────────────────

router.get('/:boardId/cards/:id/git-branch', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const branch = await getCurrentBranch(workingDir);
    res.json({ ok: true, currentBranch: branch, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取当前分支失败' });
  }
});

router.post('/:boardId/cards/:id/git-branch', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    let targetBranch = req.body?.branchName;
    if (!targetBranch) {
      const cleanRef = (card.external_ref || card.id).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 30);
      targetBranch = `feat/task-${cleanRef}`;
    }
    const result = await switchOrCreateBranch(workingDir, targetBranch);
    if (result.error) {
      return res.status(400).json({ ok: false, error: result.error });
    }
    res.json({ ok: true, ...result, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '切换或创建分支失败' });
  }
});

// ─── Direct Git Commit & Push ─────────────────────────────────────────────

router.post('/:boardId/cards/:id/git-commit', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const { message, push } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ ok: false, error: 'Commit message 不能为空' });
    }
    const result = await gitCommitAndPush(workingDir, message.trim(), !!push);
    if (!result.success) {
      return res.status(400).json({ ok: false, error: result.error });
    }
    res.json({ ok: true, ...result, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || 'Git Commit 失败' });
  }
});

// ─── Open in IDE / Editor ─────────────────────────────────────────────────

router.post('/:boardId/cards/:id/open-editor', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const editor = req.body?.editor || 'vscode';
    const result = await openInEditor(workingDir, editor);
    res.json({ ok: result.success, message: result.message, editor, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '唤起编辑器失败' });
  }
});

function resolveBoardWorkingDir(boardId: string): string {
  const board = listBoards().find(b => b.id === boardId);
  if (board?.working_dir) return board.working_dir;
  return process.cwd();
}

// ─── Project Repository & Code Inspection ──────────────────────────────────

router.get('/:boardId/repo', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const repoInfo = await getProjectRepoInfo(workingDir);
    res.json({ ok: true, repo: repoInfo });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取仓库信息失败' });
  }
});

router.get('/:boardId/repo/tree', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const subPath = String(req.query.subPath || '');
    const tree = getProjectFileTree(workingDir, subPath);
    res.json({ ok: true, tree, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取目录结构失败' });
  }
});

router.get('/:boardId/repo/file', (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const reqPath = String(req.query.path || '');
    if (!reqPath) return res.status(400).json({ error: 'path is required' });

    const base = path.resolve(workingDir);
    const resolved = path.isAbsolute(reqPath) ? path.resolve(reqPath) : path.resolve(base, reqPath);
    if (!resolved.startsWith(base + path.sep) && resolved !== base) {
      return res.status(403).json({ error: 'Path escapes workingDir' });
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return res.status(404).json({ error: 'File not found' });
    }

    const stat = fs.statSync(resolved);
    if (stat.size > 512 * 1024) {
      return res.status(413).json({ error: '文件过大（超过 512KB），请在本地编辑器中打开' });
    }

    const content = fs.readFileSync(resolved, 'utf8');
    const relativePath = path.relative(base, resolved);
    res.json({ ok: true, content, path: resolved, relativePath, size: stat.size });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '读取文件失败' });
  }
});

router.post('/:boardId/repo/git-cmd', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { command } = req.body || {};
    if (!command || typeof command !== 'string') {
      return res.status(400).json({ error: 'command is required' });
    }
    const result = await runProjectGitCommand(workingDir, command);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ success: false, code: 1, error: e?.message || '执行 Git 命令失败' });
  }
});

router.post('/:boardId/repo/git-init', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const result = await ensureGitRepo(workingDir);
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '初始化 Git 仓库失败' });
  }
});

// Merge a card's feature branch into main (or master) and optionally delete the local branch
router.post('/:boardId/cards/:id/merge-to-main', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card || card.board_id !== req.params.boardId) {
      return res.status(404).json({ ok: false, error: '卡片不存在' });
    }
    const branch = (card.git_branch || '').trim();
    if (!branch) {
      return res.status(400).json({ ok: false, error: '该卡片尚未关联 Git 分支' });
    }
    if (branch === 'main' || branch === 'master') {
      return res.status(400).json({ ok: false, error: `当前分支已是主干 (${branch})` });
    }
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const { withGitTreeLock } = await import('../services/gitTreeMutex');
    const deleteBranch = req.body?.deleteBranch !== false;

    const result = await withGitTreeLock(workingDir, async () => {
      const st = await runProjectGitCommand(workingDir, 'status --porcelain');
      if (st.success && st.stdout.trim()) {
        await runProjectGitCommand(workingDir, 'add -A');
        await runProjectGitCommand(workingDir, `commit -m "chore(${card.id}): pre-merge commit"`);
      }
      const hasMain = await runProjectGitCommand(workingDir, 'rev-parse --verify main');
      const baseBranch = hasMain.success ? 'main' : 'master';
      const co = await runProjectGitCommand(workingDir, `checkout ${baseBranch}`);
      if (!co.success) {
        throw new Error(`切换到主干 ${baseBranch} 失败: ${co.stderr || co.stdout}`);
      }
      const merge = await runProjectGitCommand(workingDir, `merge --no-ff ${JSON.stringify(branch)} -m ${JSON.stringify(`merge: ${branch} (${card.title})`)}`);
      if (!merge.success) {
        await runProjectGitCommand(workingDir, 'merge --abort').catch(() => {});
        await runProjectGitCommand(workingDir, `checkout ${JSON.stringify(branch)}`).catch(() => {});
        throw new Error(`合并冲突或失败，已自动中止: ${(merge.stderr || merge.stdout).slice(0, 200)}`);
      }
      const shaRes = await runProjectGitCommand(workingDir, 'rev-parse HEAD');
      let deletedBranch = false;
      if (deleteBranch) {
        const del = await runProjectGitCommand(workingDir, `branch -d ${JSON.stringify(branch)}`);
        deletedBranch = del.success;
      }
      return { baseBranch, mergedBranch: branch, deletedBranch, commitSha: shaRes.stdout.trim() };
    });

    try {
      addCardComment(
        card.id,
        '系统',
        `🔀 已将分支 \`${result.mergedBranch}\` 合并回 \`${result.baseBranch}\`（${result.commitSha.slice(0, 8)}）${result.deletedBranch ? '，并已清理本地特性分支' : ''}。`
      );
    } catch {}

    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '合并主干失败' });
  }
});

// Safe one-click rollback for the latest commit or dirty working-tree changes
router.post('/:boardId/cards/:id/rollback', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card || card.board_id !== req.params.boardId) {
      return res.status(404).json({ ok: false, error: '卡片不存在' });
    }
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const { withGitTreeLock } = await import('../services/gitTreeMutex');

    const result = await withGitTreeLock(workingDir, async () => {
      const st = await runProjectGitCommand(workingDir, 'status --porcelain');
      if (st.success && st.stdout.trim()) {
        await runProjectGitCommand(workingDir, 'checkout -- .');
        return { mode: 'working_tree', message: '已撤销工作区未提交的跟踪文件改动' };
      }
      const headRes = await runProjectGitCommand(workingDir, 'rev-parse HEAD');
      const revertedSha = headRes.stdout.trim();
      const rev = await runProjectGitCommand(workingDir, 'revert --no-edit HEAD');
      if (!rev.success) {
        await runProjectGitCommand(workingDir, 'revert --abort').catch(() => {});
        throw new Error(`回滚失败（可能存在合并提交或冲突）: ${(rev.stderr || rev.stdout).slice(0, 200)}`);
      }
      const newHead = await runProjectGitCommand(workingDir, 'rev-parse HEAD');
      return {
        mode: 'revert_commit',
        revertedSha,
        commitSha: newHead.stdout.trim(),
        message: `已安全回滚提交 ${revertedSha.slice(0, 8)}（生成回滚提交 ${newHead.stdout.trim().slice(0, 8)}）`,
      };
    });

    try {
      addCardComment(
        card.id,
        '系统',
        `⏪ 代码回滚：${result.message}`
      );
    } catch {}

    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '回滚失败' });
  }
});

// ─── Local Dev Server & Process Management ────────────────────────────────

router.get('/:boardId/dev-server', (req, res) => {
  const workingDir = (req.query?.workingDir as string) || resolveBoardWorkingDir(req.params.boardId);
  const status = getDevServerStatus(req.params.boardId, workingDir);
  const scripts = detectAvailableScripts(workingDir);
  res.json({ ok: true, status, scripts });
});

router.post('/:boardId/dev-server/start', async (req, res) => {
  try {
    const workingDir = req.body?.workingDir || resolveBoardWorkingDir(req.params.boardId);
    const { command } = req.body || {};
    const status = await startDevServer(req.params.boardId, workingDir, command);
    res.json({ ok: true, status });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '启动服务失败' });
  }
});

router.post('/:boardId/dev-server/stop', async (req, res) => {
  try {
    const status = await stopDevServer(req.params.boardId);
    res.json({ ok: true, status });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '停止服务失败' });
  }
});

router.post('/:boardId/dev-server/restart', async (req, res) => {
  try {
    const workingDir = req.body?.workingDir || resolveBoardWorkingDir(req.params.boardId);
    const { command } = req.body || {};
    const status = await restartDevServer(req.params.boardId, workingDir, command);
    res.json({ ok: true, status });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '重启服务失败' });
  }
});

router.post('/:boardId/dev-server/health', async (req, res) => {
  try {
    const status = await checkDevServerHealth(req.params.boardId);
    res.json({ ok: true, status });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '健康校验失败' });
  }
});

router.get('/:boardId/dev-server/logs', (req, res) => {
  const since = req.query.since ? parseInt(String(req.query.since), 10) : undefined;
  const logs = getDevServerLogs(req.params.boardId, since);
  res.json({ ok: true, logs });
});

router.post('/:boardId/dev-server/clear-logs', (req, res) => {
  clearDevServerLogs(req.params.boardId);
  res.json({ ok: true });
});

router.get('/:boardId/dev-server/stream', (req, res) => {
  const workingDir = resolveBoardWorkingDir(req.params.boardId);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  (res as any).flushHeaders?.();

  // Send initial batch of existing logs
  const existing = getDevServerLogs(req.params.boardId);
  for (const item of existing) {
    res.write(`data: ${JSON.stringify({ type: 'log', item })}\n\n`);
  }

  // Subscribe to live logs
  const unsubscribe = subscribeDevServerLogs(req.params.boardId, workingDir, (item) => {
    res.write(`data: ${JSON.stringify({ type: 'log', item })}\n\n`);
  });

  // Heartbeat ping
  const ping = setInterval(() => {
    res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(ping);
    unsubscribe();
  });
});

// Same-origin reverse proxy for remote/ngrok preview of the board's local DevServer
router.use('/:boardId/preview', async (req, res) => {
  try {
    const boardId = req.params.boardId;
    const workingDir = resolveBoardWorkingDir(boardId);
    const st = getDevServerStatus(boardId, workingDir);
    const port = st.port || detectExpectedPort(workingDir, st.command || 'npm run dev') || 4001;
    const orchestratorPort = Number(process.env.PORT) || 3000;
    if (port === orchestratorPort) {
      return res.status(400).send('不能将编排器自身端口作为预览代理目标');
    }

    const subPath = req.url && req.url.startsWith('/') ? req.url : `/${req.url || ''}`;
    const targetUrl = `http://127.0.0.1:${port}${subPath}`;

    const fwdHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!v) continue;
      const lower = k.toLowerCase();
      if (['host', 'connection', 'content-length', 'accept-encoding', 'cookie', 'authorization'].includes(lower)) continue;
      fwdHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
    }

    const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase());
    let body: any = undefined;
    if (hasBody && req.body !== undefined) {
      body = typeof req.body === 'string' || Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body);
      if (!fwdHeaders['content-type']) fwdHeaders['content-type'] = 'application/json';
    }

    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: fwdHeaders,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });

    const prefix = `/api/boards/${encodeURIComponent(boardId)}/preview`;
    upstream.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (['transfer-encoding', 'content-encoding', 'content-length', 'connection'].includes(lower)) return;
      if (lower === 'location' && val.startsWith('/')) {
        res.setHeader('Location', `${prefix}${val}`);
        return;
      }
      res.setHeader(key, val);
    });

    const contentType = upstream.headers.get('content-type') || '';
    res.status(upstream.status);

    if (contentType.includes('text/html')) {
      let html = await upstream.text();
      // Rewrite root-relative links & fetch/form paths so SSR pages & client fetches work under /preview/
      html = html
        .replace(/(href|src|action)=(["'])\/(?!\/)/gi, `$1=$2${prefix}/`)
        .replace(/fetch\(\s*(["'])\/(?!\/)/g, `fetch($1${prefix}/`);
      return res.send(html);
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.send(buf);
  } catch (e: any) {
    return res.status(502).send(`
      <div style="font-family:sans-serif;padding:32px;text-align:center;color:#475569">
        <h3 style="color:#e11d48">本地预览服务未就绪</h3>
        <p style="font-size:13px">${String(e?.message || e)}</p>
        <p style="font-size:12px;color:#94a3b8">请先在看板按 D 启动本地服务，或等待服务端口就绪后刷新。</p>
      </div>
    `);
  }
});

// ─── AI Code Review Gate ──────────────────────────────────────────────────

router.post('/:boardId/cards/:id/code-review', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const { diffOverride } = req.body || {};
    const report = await runAiCodeReview({
      boardId: req.params.boardId,
      cardId: card.id,
      workingDir,
      diffOverride,
      contextTitle: card.title,
    });
    res.json({ ok: true, report });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '代码审查失败' });
  }
});

router.get('/:boardId/cards/:id/code-review', (req, res) => {
  const report = getLatestCodeReviewReport(req.params.boardId, req.params.id);
  res.json({ ok: true, report });
});

router.post('/:boardId/cards/:id/code-review/adopt', (req, res) => {
  const { issueId } = req.body || {};
  if (!issueId) return res.status(400).json({ error: 'issueId is required' });
  const result = adoptReviewIssueToChecklist(req.params.boardId, req.params.id, issueId);
  if (!result.success) {
    return res.status(400).json({ ok: false, error: '采纳问题失败，未找到该问题或审查报告' });
  }
  res.json({ ok: true, ...result });
});

router.post('/:boardId/repo/code-review', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { diffOverride } = req.body || {};
    const report = await runAiCodeReview({
      boardId: req.params.boardId,
      workingDir,
      diffOverride,
    });
    res.json({ ok: true, report });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '代码审查失败' });
  }
});

router.get('/:boardId/repo/code-review', (req, res) => {
  const report = getLatestCodeReviewReport(req.params.boardId);
  res.json({ ok: true, report });
});

// ─── Git Worktree Isolation per Card ──────────────────────────────────────

router.post('/:boardId/cards/:id/worktree', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    let branchName = req.body?.branchName;
    if (!branchName) {
      const cleanRef = (card.external_ref || card.id).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 30);
      branchName = `feat/task-${cleanRef}`;
    }
    const result = await ensureCardWorktree(workingDir, card.id, branchName);
    res.json({ ok: result.success, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '创建工作区沙箱失败' });
  }
});

router.delete('/:boardId/cards/:id/worktree', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const result = await removeCardWorktree(workingDir, card.id);
    res.json({ ok: result.success, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '删除工作区沙箱失败' });
  }
});

router.get('/:boardId/worktrees', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const worktrees = await listCardWorktrees(workingDir);
    res.json({ ok: true, worktrees });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取工作区列表失败' });
  }
});

// ─── Pull Request / Merge Request Generator ───────────────────────────────

router.post('/:boardId/cards/:id/generate-pr', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const { baseBranch = 'main', create, title, body } = req.body || {};
    const details = await generatePullRequestDetails(card, workingDir, baseBranch);
    // Optional real creation via `gh pr create` — falls back to the compare
    // URL when gh is missing/failed (creation.error explains why).
    let creation: Awaited<ReturnType<typeof createPullRequestViaGh>> | undefined;
    if (create) {
      creation = await createPullRequestViaGh({
        title: typeof title === 'string' && title.trim() ? title.trim() : details.prTitle,
        body: typeof body === 'string' && body.trim() ? body : details.prBody,
        baseBranch: details.baseBranch,
        headBranch: details.headBranch,
      }, workingDir);
    }
    res.json({ ok: true, ...details, ...(creation ? { creation } : {}) });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '生成 PR 失败' });
  }
});

// ─── Lark / Feishu Interactive Card Broadcast ─────────────────────────────

router.post('/:boardId/cards/:id/broadcast-lark', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const workingDir = resolveCardWorkingDir(card, req.params.boardId);
    const branch = await getCurrentBranch(workingDir).catch(() => undefined);
    const { webhookUrl, eventType, summary, gitSha } = req.body || {};

    const result = await sendLarkCardBroadcast({
      webhookUrl,
      card,
      eventType: eventType || (card.status === 'done' ? 'done' : 'review'),
      summary,
      gitSha,
      branch,
    });
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ success: false, message: e?.message || '飞书群推送失败' });
  }
});

// ─── Card Comments & Lark Discussion Sync ─────────────────────────────────

router.get('/:boardId/cards/:id/comments', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const comments = await getCardComments(card);
    res.json({ ok: true, comments });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取评论失败' });
  }
});

router.post('/:boardId/cards/:id/comments', async (req, res) => {
  try {
    const card = getCard(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const { author, content, syncToFeishu } = req.body || {};
    const result = await addCommentToCard(card, { author, content, syncToFeishu });
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '发表评论失败' });
  }
});

router.delete('/:boardId/cards/:id/comments/:commentId', (req, res) => {
  try {
    removeCardComment(req.params.commentId);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '删除评论失败' });
  }
});

// ─── Project Memory (项目记忆查看/整理/全局记忆编辑) ────────────────────────

router.get('/:boardId/memory', (req, res) => {
  const board = listBoards().find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  const workingDir = board.working_dir || '';
  try {
    const cm = contextMemoryShared;
    const proj = workingDir ? cm.readProjectMemory(workingDir) : { decisions: '', lessons: '', skillsIndex: [] };
    const count = (s: string) => s.split('\n').filter((l: string) => l.trim().startsWith('- ')).length;

    const knowledgeDocs: Array<{ name: string; source: 'ai-knowledge' | 'docs'; preview: string }> = [];
    if (workingDir) {
      const kDir = path.join(workingDir, '.knowledge');
      for (const fname of ['README.md', 'architecture.md', 'workflows.md']) {
        const fp = path.join(kDir, fname);
        if (fs.existsSync(fp)) {
          try {
            const raw = fs.readFileSync(fp, 'utf8').trim();
            if (raw) knowledgeDocs.push({ name: `.knowledge/${fname}`, source: 'ai-knowledge', preview: raw.slice(0, 1200) });
          } catch { /* ignore */ }
        }
      }
      const docsDir = path.join(workingDir, 'docs');
      if (fs.existsSync(docsDir)) {
        try {
          const mdFiles = fs.readdirSync(docsDir).filter(f => f.endsWith('.md')).sort().slice(0, 12);
          for (const fname of mdFiles) {
            const fp = path.join(docsDir, fname);
            try {
              const raw = fs.readFileSync(fp, 'utf8').trim();
              if (raw) knowledgeDocs.push({ name: `docs/${fname}`, source: 'docs', preview: raw.slice(0, 600) });
            } catch { /* ignore */ }
          }
        } catch { /* ignore */ }
      }
    }

    res.json({
      ok: true,
      workingDir,
      user: cm.getUserMemory(),
      decisions: proj.decisions,
      lessons: proj.lessons,
      decisionsCount: count(proj.decisions),
      lessonsCount: count(proj.lessons),
      skills: proj.skillsIndex,
      knowledgeDocs,
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '读取项目记忆失败' });
  }
});

router.post('/:boardId/memory/bootstrap', async (req, res) => {
  const board = listBoards().find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  const workingDir = board.working_dir || '';
  if (!workingDir) {
    return res.status(400).json({ ok: false, error: '项目未配置工作目录，无法生成本地设计文档与记忆' });
  }
  try {
    const { ensureProjectKnowledgeBase } = await import('../services/projectKnowledgeService');
    const overview = await ensureProjectKnowledgeBase(board.id, workingDir);

    const cm = contextMemoryShared;
    const existing = cm.readProjectMemory(workingDir);
    const seedDecisions: string[] = [];
    if (!existing.decisions.trim()) {
      const pkgPath = path.join(workingDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          const deps = Object.keys(pkg.dependencies || {}).slice(0, 10).join(', ');
          seedDecisions.push(`项目工程基线：${pkg.name || board.title}（依赖：${deps || '无'}），架构与流程归档于 .ai-knowledge/`);
        } catch { /* ignore */ }
      }
      const docsDir = path.join(workingDir, 'docs');
      if (fs.existsSync(docsDir)) {
        try {
          const mdFiles = fs.readdirSync(docsDir).filter(f => f.endsWith('.md')).sort().slice(0, 10);
          if (mdFiles.length > 0) {
            seedDecisions.push(`项目设计文档索引（docs/）：${mdFiles.join(', ')}`);
          }
        } catch { /* ignore */ }
      }
      if (seedDecisions.length === 0) {
        seedDecisions.push(`项目 ${board.title} 已初始化本地知识库（.knowledge/README.md、architecture.md、workflows.md）`);
      }
      cm.appendMemoryLedger(workingDir, 'bootstrap', { decisions: seedDecisions, lessons: [] });
    }

    res.json({ ok: true, overview, seededDecisions: seedDecisions.length });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '初始化项目设计文档与记忆失败' });
  }
});

router.post('/:boardId/memory/deep-analyze', async (req, res) => {
  const board = listBoards().find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  const workingDir = board.working_dir || '';
  if (!workingDir) {
    return res.status(400).json({ ok: false, error: '项目未配置工作目录，无法执行深度分析' });
  }
  try {
    const { runDeepProjectAnalysis } = await import('../services/projectKnowledgeService');
    const result = await runDeepProjectAnalysis(board.id, {
      workingDir,
      force: req.body?.force !== false,
    });
    res.status(result.ok ? 200 : 500).json(result);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '深度分析失败' });
  }
});

router.get('/:boardId/memory/export', async (req, res) => {
  try {
    const { buildProjectKnowledgeBundleMarkdown } = await import('../services/projectKnowledgeService');
    const { filename, markdown } = await buildProjectKnowledgeBundleMarkdown(req.params.boardId);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(markdown);
  } catch (e: any) {
    res.status(e?.message === 'board not found' ? 404 : 500).json({ ok: false, error: e?.message || '导出失败' });
  }
});

router.post('/:boardId/memory/entry', (req, res) => {
  const board = listBoards().find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  if (!board.working_dir) {
    return res.status(400).json({ ok: false, error: '项目未配置工作目录' });
  }
  const type = req.body?.type === 'decision' ? 'decision' : 'lesson';
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ ok: false, error: '内容不能为空' });

  try {
    contextMemoryShared.appendMemoryLedger(board.working_dir, 'manual', {
      decisions: type === 'decision' ? [text.slice(0, 500)] : [],
      lessons: type === 'lesson' ? [text.slice(0, 500)] : [],
    });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '写入失败' });
  }
});

router.post('/:boardId/memory/consolidate', async (req, res) => {
  const board = listBoards().find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  if (!board.working_dir) {
    return res.status(400).json({ ok: false, error: '项目未配置工作目录，无账本可整理' });
  }
  try {
    const { consolidateLedgers } = await import('../services/memoryConsolidation');
    const result = await consolidateLedgers(board.working_dir);
    res.json({ ok: result.ok, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '整理账本失败' });
  }
});

router.put('/:boardId/memory/user', (req, res) => {
  const content = String(req.body?.content ?? '');
  if (content.length > 4096) {
    return res.status(400).json({ ok: false, error: '全局记忆过长（上限 4096 字符）' });
  }
  setSetting('memory_user_md', content.trim());
  res.json({ ok: true });
});

// ─── ⑥ 拆解确认闸：确认后派发就绪子任务 ────────────────────────────────────

router.post('/:boardId/cards/:id/dispatch-children', async (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  try {
    const { confirmDispatchChildren } = await import('../services/projectKickoffService');
    const result = await confirmDispatchChildren(req.params.boardId, req.params.id);
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '确认派发失败' });
  }
});

// ─── K0 Project Kickoff Pipeline: 拉取待办→拆分→派发→Sprint→回写飞书 ────────

router.post('/:boardId/kickoff', async (req, res) => {
  try {
    const { runProjectKickoff } = await import('../services/projectKickoffService');
    const result = await runProjectKickoff(req.params.boardId, {
      mode: ['auto', 'single', 'multi'].includes(req.body?.mode) ? req.body.mode : 'auto',
      maxDecompose: req.body?.maxDecompose !== undefined ? Number(req.body.maxDecompose) : undefined,
    });
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '项目启动流水执行失败' });
  }
});

// ─── Readiness Gate: re-judge one card's context with its comment feed ─────

async function autoDispatchCardOrChildren(boardId: string, cardId: string): Promise<string[]> {
  const allCards = listCards(boardId);
  const children = allCards.filter(c => c.parent_card_id === cardId);
  const dispatched: string[] = [];
  if (children.length > 0) {
    for (const ch of children) {
      if (['backlog', 'todo'].includes(ch.status) && (ch.agent_status || 'idle') === 'idle') {
        const deps = Array.isArray(ch.depends_on) ? ch.depends_on : [];
        const depsDone = deps.every(depId => allCards.find(x => x.id === depId)?.status === 'done');
        if (depsDone) {
          await boardDispatchQueue.enqueueOrDispatch({ boardId, cardId: ch.id, executor: 'claude', nodeId: 'auto' });
          dispatched.push(ch.id);
        }
      }
    }
  } else {
    const c = getCard(cardId);
    if (c && ['backlog', 'todo'].includes(c.status) && (c.agent_status || 'idle') === 'idle') {
      await boardDispatchQueue.enqueueOrDispatch({ boardId, cardId, executor: 'claude', nodeId: 'auto' });
      dispatched.push(cardId);
    }
  }
  return dispatched;
}

router.post('/:boardId/cards/:id/clarify', async (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  try {
    const { recheckCardReadiness } = await import('../services/readinessGate');
    const result = await recheckCardReadiness(req.params.boardId, req.params.id);
    let dispatchedCardIds: string[] = [];
    if (result.assessment?.ready) {
      dispatchedCardIds = await autoDispatchCardOrChildren(req.params.boardId, req.params.id);
    }
    res.json({ ok: true, ...result, dispatchedCardIds });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '重新评估失败' });
  }
});

// ─── Deploy Matrix: run the card's deploy targets on their machines ────────

router.post('/:boardId/cards/:id/deploy', async (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  if (!Array.isArray(card.deploy_targets) || card.deploy_targets.length === 0) {
    return res.status(400).json({ error: '该卡片未配置部署目标（deploy_targets）' });
  }
  const board = listBoards().find(b => b.id === req.params.boardId);
  try {
    const { executeDeployTargets } = await import('../services/deployMatrixService');
    const results = await executeDeployTargets(card, board?.working_dir);
    res.json({ ok: results.every(r => r.success), results });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '部署矩阵执行失败' });
  }
});

// ─── Feishu Release / Launch Approval Workflow ────────────────────────────

router.post('/:boardId/release-approval', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { version, title, description, cardIds = [], applicant = '研发团队', webhookUrl } = req.body || {};
    if (!version || !title) {
      return res.status(400).json({ error: 'version and title are required' });
    }
    const allCards = listCards(req.params.boardId);
    const selectedCards = cardIds.length > 0
      ? allCards.filter(c => cardIds.includes(c.id))
      : allCards.filter(c => c.status === 'done' || c.status === 'review');

    const result = await createReleaseApproval({
      boardId: req.params.boardId,
      version,
      title,
      description: description || `发布版本 ${version}，包含 ${selectedCards.length} 项变更。`,
      cardIds: selectedCards.map(c => c.id),
      cards: selectedCards,
      applicant,
      workingDir,
      webhookUrl,
    });
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '发起发版审批失败' });
  }
});

router.get('/:boardId/release-approvals', (req, res) => {
  const approvals = listReleaseApprovals(req.params.boardId);
  res.json({ ok: true, approvals });
});

// ─── Skill Governance & Tech Stack Gate ────────────────────────────────────

router.get('/:boardId/governance/catalog', async (_req, res) => {
  try {
    const { SkillGovernanceService } = await import('../services/skillGovernanceService');
    const catalog = SkillGovernanceService.listCatalog();
    res.json({ ok: true, ...catalog });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取治理技能目录失败' });
  }
});

router.get('/:boardId/governance/status', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { SkillGovernanceService } = await import('../services/skillGovernanceService');
    const status = SkillGovernanceService.getProjectGovernanceStatus(workingDir);
    res.json({ ok: true, status, workingDir });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '获取工程治理状态失败' });
  }
});

router.post('/:boardId/governance/recommend', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { prompt } = req.body || {};
    const { SkillGovernanceService } = await import('../services/skillGovernanceService');
    const recommendation = await SkillGovernanceService.recommendSkills(workingDir, prompt);
    res.json({ ok: true, ...recommendation });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '生成治理技能推荐失败' });
  }
});

router.post('/:boardId/governance/apply', async (req, res) => {
  try {
    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { skills = [] } = req.body || {};
    if (!Array.isArray(skills) || skills.length === 0) {
      return res.status(400).json({ error: '请提供要安装的技能列表' });
    }
    const { SkillGovernanceService } = await import('../services/skillGovernanceService');
    const result = await SkillGovernanceService.applySkills(workingDir, skills);
    res.json({ ok: result.success, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '安装治理技能失败' });
  }
});

router.post('/:boardId/cards/:id/approve-tech-stack', async (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  const { skills, architecture } = req.body || {};
  const currentSelection = card.tech_stack_selection || {
    status: 'pending_approval',
    architecture: architecture || '标准工程架构',
    skills: skills || [],
    rationale: '人工确认通过技术选型',
  };

  const updatedSelection = {
    ...currentSelection,
    status: 'approved' as const,
    architecture: architecture || currentSelection.architecture,
    skills: skills || currentSelection.skills,
    approved_by: '人工确认',
    approved_at: new Date().toISOString(),
  };

  const workingDir = resolveBoardWorkingDir(req.params.boardId);
  let installResult = null;
  if (updatedSelection.skills && updatedSelection.skills.length > 0) {
    try {
      const { SkillGovernanceService } = await import('../services/skillGovernanceService');
      installResult = await SkillGovernanceService.applySkills(workingDir, updatedSelection.skills);
    } catch {}
  }

  updateCard(card.id, {
    tech_stack_selection: updatedSelection,
  });

  addCardComment(card.id, '人工确认', `✅ 技术选型门禁通过：采纳「${updatedSelection.architecture}」，已挂载治理技能：${updatedSelection.skills.join(', ')}。正在自动恢复派发开发…`, 'system');

  let dispatchedCardIds: string[] = [];
  try {
    dispatchedCardIds = await autoDispatchCardOrChildren(req.params.boardId, card.id);
  } catch { /* best effort */ }

  res.json({ ok: true, tech_stack_selection: updatedSelection, installResult, dispatchedCardIds });
});

router.post('/:boardId/cards/:id/run-test-case', async (req, res) => {
  const card = getCard(req.params.id);
  if (!card || card.board_id !== req.params.boardId) {
    return res.status(404).json({ error: 'card not found' });
  }
  const { testCaseId } = req.body || {};
  const testCases: any[] = Array.isArray(card.test_cases) ? card.test_cases : [];
  const tc = testCases.find(t => t.id === testCaseId);
  if (!tc) {
    return res.status(404).json({ error: '未找到对应的测试用例' });
  }
  if (!tc.reproduce_command) {
    return res.status(400).json({ error: '该测试用例未定义可执行的复现命令' });
  }

  const workingDir = resolveBoardWorkingDir(req.params.boardId) || process.cwd();
  const { exec } = await import('child_process');

  exec(tc.reproduce_command, { cwd: workingDir, timeout: 15000 }, (error, stdout, stderr) => {
    const rawOutput = (stdout || '') + (stderr ? '\n' + stderr : '');
    const passed = !error;
    tc.actual_result = rawOutput.slice(0, 500).trim() || (passed ? '命令执行成功，退出码 0' : `执行失败，退出码 ${error?.code || 1}`);
    tc.passed = passed;
    tc.verified_at = new Date().toISOString();

    updateCard(card.id, { test_cases: testCases });
    res.json({ ok: true, testCase: tc, output: rawOutput, passed });
  });
});

// ─── Git Remote URL Binding & Auto-Branching ───────────────────────────────

router.post('/:boardId/repo/bind-remote', async (req, res) => {
  try {
    const board = listBoards().find(b => b.id === req.params.boardId);
    if (!board) return res.status(404).json({ error: 'board not found' });

    const { remoteUrl, workingDir: explicitDir } = req.body || {};
    if (!remoteUrl || typeof remoteUrl !== 'string' || !remoteUrl.trim()) {
      return res.status(400).json({ error: '请提供有效的 Git 仓库地址 (如 https://github.com/user/repo.git)' });
    }

    const trimmedUrl = remoteUrl.trim();
    const targetDir = explicitDir || resolveBoardWorkingDir(req.params.boardId);
    const { bindGitRemoteRepo } = await import('../projectTooling');
    const result = await bindGitRemoteRepo(targetDir, trimmedUrl);

    updateBoard(req.params.boardId, { git_remote_url: trimmedUrl });

    res.json({ ok: result.success, ...result, git_remote_url: trimmedUrl });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '绑定 Git 远端仓库失败' });
  }
});

router.post('/:boardId/cards/:id/auto-branch', async (req, res) => {
  try {
    const board = listBoards().find(b => b.id === req.params.boardId);
    if (!board) return res.status(404).json({ error: 'board not found' });
    const card = getCard(req.params.id);
    if (!card || card.board_id !== req.params.boardId) {
      return res.status(404).json({ error: 'card not found' });
    }

    const { remoteUrl } = req.body || {};
    const effectiveRemote = (typeof remoteUrl === 'string' && remoteUrl.trim())
      ? remoteUrl.trim()
      : board.git_remote_url;

    if (remoteUrl && typeof remoteUrl === 'string' && remoteUrl.trim()) {
      updateBoard(board.id, { git_remote_url: remoteUrl.trim() });
    }

    const workingDir = resolveBoardWorkingDir(req.params.boardId);
    const { ensureCardGitBranch } = await import('../projectTooling');
    const result = await ensureCardGitBranch(workingDir, { ...card, git_branch: null }, effectiveRemote);

    if (result.success && result.branch) {
      updateCard(card.id, { git_branch: result.branch });
      addCardComment(card.id, '系统', `🌿 已根据任务信息自动创建并关联 Git 分支：\`${result.branch}\`${effectiveRemote ? ` (远端: ${effectiveRemote})` : ''}`, 'system');
    }

    res.json({ ok: result.success, ...result, git_remote_url: effectiveRemote || null });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '自动创建分支失败' });
  }
});

// ─── Project Local Knowledge Base (.knowledge/) ────────────────────────────

router.get('/:boardId/knowledge', async (req, res) => {
  try {
    const { ensureProjectKnowledgeBase } = await import('../services/projectKnowledgeService');
    const overview = await ensureProjectKnowledgeBase(req.params.boardId);
    res.json({ ok: true, ...overview });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '读取项目本地知识库失败' });
  }
});

router.post('/:boardId/knowledge/sync', async (req, res) => {
  try {
    const { ensureProjectKnowledgeBase, archiveTaskToProjectKnowledge } = await import('../services/projectKnowledgeService');
    const cards = listCards(req.params.boardId).filter(c => !c.deleted_at && (c.status === 'done' || c.agent_summary || (c.test_cases && c.test_cases.length > 0)));
    const archived: string[] = [];
    for (const c of cards) {
      const resArchive = await archiveTaskToProjectKnowledge(c.id, c.agent_run_id);
      if (resArchive) archived.push(c.id);
    }
    const overview = await ensureProjectKnowledgeBase(req.params.boardId);
    res.json({ ok: true, archivedCount: archived.length, archivedCardIds: archived, ...overview });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '同步归档项目知识库失败' });
  }
});

export default router;


