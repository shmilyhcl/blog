import { Router, Request, Response } from 'express';
import { getDatabase } from '../database';
import { Category, CreateCategoryInput } from '../types';

const router = Router();

// GET /api/categories
router.get('/', (_req: Request, res: Response) => {
  const db = getDatabase();
  const categories = db.prepare('SELECT * FROM categories ORDER BY name ASC').all() as Category[];
  res.json(categories);
});

// POST /api/categories
router.post('/', (req: Request, res: Response) => {
  const { name, color } = req.body as CreateCategoryInput;

  if (!name || typeof name !== 'string' || name.trim().length === 0) {
    res.status(400).json({ error: 'Category name is required' });
    return;
  }

  if (!color || typeof color !== 'string') {
    res.status(400).json({ error: 'Category color is required' });
    return;
  }

  const db = getDatabase();

  try {
    const result = db.prepare('INSERT INTO categories (name, color) VALUES (?, ?)').run(
      name.trim(),
      color
    );
    const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid) as Category;
    res.status(201).json(category);
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
      res.status(409).json({ error: 'Category name already exists' });
      return;
    }
    throw err;
  }
});

// DELETE /api/categories/:id
router.delete('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid category ID' });
    return;
  }

  const db = getDatabase();
  const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Category not found' });
    return;
  }

  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  res.status(204).send();
});

export default router;
