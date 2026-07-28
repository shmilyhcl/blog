import { Router, Request, Response } from 'express';
import { getDatabase } from '../database';
import { Task, TaskWithCategory, CreateTaskInput, UpdateTaskInput } from '../types';

const router = Router();

// GET /api/tasks — list all tasks with category info
router.get('/', (_req: Request, res: Response) => {
  const db = getDatabase();
  const tasks = db.prepare(`
    SELECT t.*,
      CASE WHEN t.category_id IS NOT NULL
        THEN json_object('id', c.id, 'name', c.name, 'color', c.color, 'created_at', c.created_at)
        ELSE NULL
      END as category
    FROM tasks t
    LEFT JOIN categories c ON t.category_id = c.id
    ORDER BY t.position ASC, t.created_at ASC
  `).all() as (Task & { category: string | null })[];

  const result: TaskWithCategory[] = tasks.map(t => ({
    ...t,
    category: t.category ? JSON.parse(t.category) : null,
  }));

  res.json(result);
});

// POST /api/tasks — create a new task
router.post('/', (req: Request, res: Response) => {
  const { title, description, status, priority, category_id, due_date } = req.body as CreateTaskInput;

  if (!title || typeof title !== 'string' || title.trim().length === 0) {
    res.status(400).json({ error: 'Title is required' });
    return;
  }

  const db = getDatabase();

  // Calculate position: place at end of the target status column
  const statusValue = status || 'todo';
  const maxPos = db.prepare(
    'SELECT COALESCE(MAX(position), 0) as maxPos FROM tasks WHERE status = ?'
  ).get(statusValue) as { maxPos: number };

  const insert = db.prepare(`
    INSERT INTO tasks (title, description, status, priority, category_id, due_date, position)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insert.run(
    title.trim(),
    description || '',
    statusValue,
    priority || 1,
    category_id || null,
    due_date || null,
    maxPos.maxPos + 1024
  );

  const task = db.prepare(`
    SELECT t.*,
      CASE WHEN t.category_id IS NOT NULL
        THEN json_object('id', c.id, 'name', c.name, 'color', c.color, 'created_at', c.created_at)
        ELSE NULL
      END as category
    FROM tasks t
    LEFT JOIN categories c ON t.category_id = c.id
    WHERE t.id = ?
  `).get(result.lastInsertRowid) as Task & { category: string | null };

  const taskWithCategory: TaskWithCategory = {
    ...task,
    category: task.category ? JSON.parse(task.category) : null,
  };

  res.status(201).json(taskWithCategory);
});

// PATCH /api/tasks/:id — update task fields
router.patch('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid task ID' });
    return;
  }

  const db = getDatabase();
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Task | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }

  const updates = req.body as UpdateTaskInput;
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.title !== undefined) {
    if (typeof updates.title !== 'string' || updates.title.trim().length === 0) {
      res.status(400).json({ error: 'Title cannot be empty' });
      return;
    }
    fields.push('title = ?');
    values.push(updates.title.trim());
  }
  if (updates.description !== undefined) {
    fields.push('description = ?');
    values.push(updates.description);
  }
  if (updates.status !== undefined) {
    if (!['todo', 'in_progress', 'done'].includes(updates.status)) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }
    fields.push('status = ?');
    values.push(updates.status);
  }
  if (updates.priority !== undefined) {
    if (![1, 2, 3].includes(updates.priority)) {
      res.status(400).json({ error: 'Priority must be 1, 2, or 3' });
      return;
    }
    fields.push('priority = ?');
    values.push(updates.priority);
  }
  if (updates.category_id !== undefined) {
    fields.push('category_id = ?');
    values.push(updates.category_id);
  }
  if (updates.due_date !== undefined) {
    fields.push('due_date = ?');
    values.push(updates.due_date);
  }
  if (updates.position !== undefined) {
    fields.push('position = ?');
    values.push(updates.position);
  }

  if (fields.length === 0) {
    res.status(400).json({ error: 'No fields to update' });
    return;
  }

  fields.push('updated_at = CURRENT_TIMESTAMP');
  values.push(id);

  db.prepare(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  const task = db.prepare(`
    SELECT t.*,
      CASE WHEN t.category_id IS NOT NULL
        THEN json_object('id', c.id, 'name', c.name, 'color', c.color, 'created_at', c.created_at)
        ELSE NULL
      END as category
    FROM tasks t
    LEFT JOIN categories c ON t.category_id = c.id
    WHERE t.id = ?
  `).get(id) as Task & { category: string | null };

  res.json({
    ...task,
    category: task.category ? JSON.parse(task.category) : null,
  });
});

// DELETE /api/tasks/:id
router.delete('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid task ID' });
    return;
  }

  const db = getDatabase();
  const existing = db.prepare('SELECT id FROM tasks WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }

  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  res.status(204).send();
});

export default router;
