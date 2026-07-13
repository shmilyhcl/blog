/**
 * Async task queue API routes.
 *
 * GET    /api/tasks            – list tasks (filter by type/status/docId)
 * GET    /api/tasks/:id        – get a single task
 * POST   /api/tasks            – enqueue a new task
 * PATCH  /api/tasks/:id        – update task status/result
 */

import { Router } from 'express';
import { createTask, getTask, listTasks, updateTask } from '../db/sqlite.js';
import { AsyncTask, TaskType } from '../types/index.js';

const router = Router();

router.get('/', (req, res) => {
  const filter: any = {};
  if (req.query.type) filter.type = req.query.type;
  if (req.query.status) filter.status = req.query.status;
  if (req.query.docId) filter.docId = req.query.docId;

  res.json({ tasks: listTasks(filter) });
});

router.get('/:id', (req, res) => {
  const task = getTask(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  res.json({ task });
});

router.post('/', (req, res) => {
  const { type, payload, docId, maxRetries } = req.body;
  if (!type) return res.status(400).json({ error: 'type required' });

  const task = createTask({
    id: req.body.id || `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type: type as TaskType,
    payload: payload || {},
    docId: docId || null,
    maxRetries: maxRetries || 2,
  });

  res.status(201).json({ task });
});

router.patch('/:id', (req, res) => {
  const patch: Partial<AsyncTask> = {};
  const allowed = ['status', 'result', 'startedAt', 'completedAt', 'retryCount', 'docId'];
  for (const key of allowed) {
    if (req.body[key] !== undefined) (patch as any)[key] = req.body[key];
  }

  updateTask(req.params.id, patch);
  const task = getTask(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  res.json({ task });
});

export default router;
