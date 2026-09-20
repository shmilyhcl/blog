import express from 'express';
import {
  createBoard, listBoards, updateBoard, deleteBoard, reorderBoards,
  createCard, listCards, updateCard, deleteCard, bulkUpdateCardsLayout,
  createSprint, listSprints, getSprint, updateSprint, deleteSprint,
  activateSprint, completeSprint, getBoardStats,
  createChecklistItem, listChecklistItems, updateChecklistItem, deleteChecklistItem,
  getRun, getLogs, updateCardAgent,
} from '../db/sqlite';
import { buildTargetGoal, extractSummary, extractErrorMessage } from '../services/boardDispatch';

const router = express.Router();

const VALID_AGENT_TYPES = ['claude-developer', 'task-automation', 'story'];

// ─── Dispatch watcher (in-process polling) ─────────────────────────────

const watchers = new Map<string, NodeJS.Timeout>();

function startDispatchWatcher(runId: string, cardId: string) {
  if (watchers.has(runId)) return;
  const timer = setInterval(() => {
    const run = getRun(runId);
    if (!run) return;
    if (run.status === 'completed') {
      clearInterval(timer);
      watchers.delete(runId);
      const logs = getLogs(runId);
      const summary = extractSummary(logs);
      updateCardAgent(cardId, { agent_status: 'completed', agent_summary: summary });
    } else if (run.status === 'failed') {
      clearInterval(timer);
      watchers.delete(runId);
      const logs = getLogs(runId);
      const summary = extractErrorMessage(logs);
      updateCardAgent(cardId, { agent_status: 'failed', agent_summary: summary });
    }
  }, 2000);
  watchers.set(runId, timer);
}

// ─── Boards ────────────────────────────────────────────────────────────────

router.get('/', (_req, res) => {
  const boards = listBoards();
  res.json({ boards });
});

router.post('/', (req, res) => {
  const { title, agent_type, description } = req.body || {};
  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'title is required' });
  }
  if (!VALID_AGENT_TYPES.includes(agent_type)) {
    return res.status(400).json({ error: `agent_type must be one of: ${VALID_AGENT_TYPES.join(', ')}` });
  }
  const id = createBoard({ title, agent_type, description });
  const boards = listBoards();
  const board = boards.find(b => b.id === id);
  res.status(201).json({ board });
});

router.post('/reorder', (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids must be an array' });
  reorderBoards(ids);
  res.json({ ok: true });
});

router.patch('/:id', (req, res) => {
  const { title, description, agent_type } = req.body || {};
  if (agent_type !== undefined && !VALID_AGENT_TYPES.includes(agent_type)) {
    return res.status(400).json({ error: `agent_type must be one of: ${VALID_AGENT_TYPES.join(', ')}` });
  }
  updateBoard(req.params.id, { title, description, agent_type });
  const boards = listBoards();
  const board = boards.find(b => b.id === req.params.id);
  if (!board) return res.status(404).json({ error: 'Not found' });
  res.json({ board });
});

router.delete('/:id', (req, res) => {
  deleteBoard(req.params.id);
  res.status(204).end();
});

// ─── Cards ─────────────────────────────────────────────────────────────────

router.get('/:boardId/cards', (req, res) => {
  const cards = listCards(req.params.boardId);
  res.json({ cards });
});

router.post('/:boardId/cards', (req, res) => {
  const { title, description, sprint_id } = req.body || {};
  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'title is required' });
  }
  const id = createCard({ board_id: req.params.boardId, title, description, sprint_id });
  const cards = listCards(req.params.boardId);
  const card = cards.find(c => c.id === id);
  res.status(201).json({ card });
});

router.post('/:boardId/cards/bulk-update-layout', (req, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' });
  bulkUpdateCardsLayout(items);
  res.json({ ok: true });
});

router.patch('/:boardId/cards/:id', (req, res) => {
  updateCard(req.params.id, req.body || {});
  const cards = listCards(req.params.boardId);
  const card = cards.find(c => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: 'Not found' });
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
  res.json({ sprint });
});

// ─── Stats ───────────────────────────────────────────────────────────────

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

// ─── Card → Agent Dispatch ───────────────────────────────────────────────

router.post('/:boardId/cards/:id/dispatch', async (req, res) => {
  const boards = listBoards();
  const board = boards.find(b => b.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'board not found' });
  const cards = listCards(req.params.boardId);
  const card = cards.find(c => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: 'card not found' });

  const targetGoal = buildTargetGoal(card);
  const port = Number(process.env.PORT) || 3000;

  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/agent/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentType: board.agent_type,
        targetGoal,
      }),
    });
    if (!r.ok) {
      const text = await r.text();
      return res.status(502).json({ error: `agent run start failed: ${text}` });
    }
    const data = await r.json();
    const runId = data.run.id;

    updateCardAgent(card.id, { agent_run_id: runId, agent_status: 'running', agent_summary: null });
    startDispatchWatcher(runId, card.id);

    res.json({ runId });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
