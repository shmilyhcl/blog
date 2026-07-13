/**
 * Category management API routes.
 *
 * GET    /api/categories          – list all categories
 * POST   /api/categories          – create a category
 * DELETE /api/categories/:id      – delete a category
 */

import { Router } from 'express';
import { listCategories, createCategory, deleteCategory } from '../db/sqlite.js';

const router = Router();

router.get('/', (_req, res) => {
  res.json({ categories: listCategories() });
});

router.post('/', (req, res) => {
  const { name, slug, description, sortOrder } = req.body;
  if (!name || !slug) return res.status(400).json({ error: 'name and slug required' });

  createCategory({
    id: req.body.id || `cat_${Date.now()}`,
    name,
    slug,
    description: description || '',
    sortOrder: sortOrder || 0,
    
  });

  res.status(201).json({ success: true });
});

router.delete('/:id', (_req, res) => {
  deleteCategory(_req.params.id);
  res.json({ success: true });
});

export default router;
