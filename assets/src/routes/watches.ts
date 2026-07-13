/**
 * URL watcher config API routes.
 *
 * GET    /api/watches           – list all watches
 * GET    /api/watches/:id       – get a single watch
 * POST   /api/watches           – create a watch
 * PATCH  /api/watches/:id       – update a watch (toggle active, change interval)
 * DELETE /api/watches/:id       – delete a watch
 * POST   /api/watches/:id/fetch – manually trigger a fetch for this watch
 */

import { Router } from 'express';
import {
  createUrlWatch, getUrlWatch, listUrlWatches,
  updateUrlWatch, deleteUrlWatch,
} from '../db/sqlite.js';
import { callLlm, extractJson } from '../llm/adapter.js';
import TurndownService from 'turndown';
import crypto from 'crypto';
import { createDocument, getDocumentByPath, updateDocument } from '../db/sqlite.js';

const router = Router();
const td = new TurndownService({ headingStyle: 'atx' });

router.get('/', (req, res) => {
  const activeOnly = req.query.active === 'true';
  res.json({ watches: listUrlWatches(activeOnly) });
});

router.get('/:id', (req, res) => {
  const watch = getUrlWatch(req.params.id);
  if (!watch) return res.status(404).json({ error: 'Watch not found' });
  res.json({ watch });
});

router.post('/', (req, res) => {
  const { url, category, tags, intervalSeconds } = req.body;
  if (!url) return res.status(400).json({ error: 'url required' });

  const watch = createUrlWatch({
    id: req.body.id,
    url,
    category: category || null,
    tags: tags || [],
    intervalSeconds: intervalSeconds || 300,
    isActive: req.body.isActive ?? false,
  });

  res.status(201).json({ watch });
});

router.patch('/:id', (req, res) => {
  const patch: any = {};
  const allowed = ['url', 'category', 'tags', 'intervalSeconds', 'isActive', 'lastFetchAt', 'lastContentHash'];
  for (const key of allowed) {
    if (req.body[key] !== undefined) patch[key] = req.body[key];
  }

  updateUrlWatch(req.params.id, patch);
  const watch = getUrlWatch(req.params.id);
  if (!watch) return res.status(404).json({ error: 'Watch not found' });
  res.json({ watch });
});

router.delete('/:id', (_req, res) => {
  deleteUrlWatch(_req.params.id);
  res.json({ success: true });
});

router.post('/:id/fetch', async (req, res) => {
  const watch = getUrlWatch(req.params.id);
  if (!watch) return res.status(404).json({ error: 'Watch not found' });

  try {
    const response = await fetch(watch.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 AssetsBackend/1.0 URLWatcher' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const html = await response.text();
    const markdown = td.turndown(html);
    const contentHash = crypto.createHash('sha256').update(markdown).digest('hex');

    // Check if content changed
    if (watch.lastContentHash === contentHash) {
      updateUrlWatch(watch.id, { lastFetchAt: new Date().toISOString() });
      return res.json({ changed: false, message: 'Content unchanged' });
    }

    // Create or update document
    const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || watch.url;
    const docPath = `docs/watched/${slugify(title)}.md`;
    let doc = getDocumentByPath(docPath);

    if (doc) {
      // Update existing
      doc = updateDocument(doc!.id, { content: markdown, updatedAt: new Date().toISOString() });
    } else {
      doc = createDocument({
        title,
        path: docPath,
        category: watch.category,
        content: markdown,
        tags: watch.tags,
        sourceType: 'url',
        sourceUrl: watch.url,
      });
    }

    updateUrlWatch(watch.id, {
      lastFetchAt: new Date().toISOString(),
      lastContentHash: contentHash,
    });

    res.json({ changed: true, docId: doc?.id, contentHash });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 80);
}

export default router;
