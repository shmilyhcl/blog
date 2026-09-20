import express from 'express';
import {
  createBoard, listBoards, updateBoard, deleteBoard, reorderBoards,
  createCard, listCards, updateCard, deleteCard, bulkUpdateCardsLayout
} from '../db/sqlite';

const router = express.Router();

const VALID_AGENT_TYPES = ['claude-developer', 'task-automation', 'story'];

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

export default router;
