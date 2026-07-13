/**
 * Document CRUD API routes.
 *
 * POST   /api/docs          – create a document
 * GET    /api/docs          – list documents (with optional filters)
 * GET    /api/docs/:id      – get a single document
 * PUT    /api/docs/:id      – update a document
 * DELETE /api/docs/:id      – delete a document
 * POST   /api/docs/:id/summarize  – generate AI summary
 * POST   /api/docs/import-url     – import from URL
 * POST   /api/docs/upload         – file upload → document
 */

import { Router, Request, Response } from 'express';
import {
  createDocument, getDocument, getDocumentByPath, listDocuments,
  updateDocument, deleteDocument, addRelationship, getRelatedDocs,
  resolveRelatedIds, getStats, searchKeywords,
} from '../db/sqlite.js';
import { callLlm, extractJson } from '../llm/adapter.js';
import { SUMMARY_PROMPT, NovelParseResult } from '../llm/prompts.js';
import { MdDocument, DocCategory, ParsingStage } from '../types/index.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import TurndownService from 'turndown';

const router = Router();
const td = new TurndownService({ headingStyle: 'atx' });

// ─── Stats ────────────────────────────────────────────────────────────────

router.get('/stats', (_req: Request, res: Response) => {
  res.json({ stats: getStats() });
});

// ─── Keyword Search ───────────────────────────────────────────────────────

router.get('/search', (req: Request, res: Response) => {
  const q = String(req.query.q || '');
  const topK = Math.min(Number(req.query.topK) || 10, 50);
  if (!q) return res.status(400).json({ error: 'q parameter required' });
  res.json({ results: searchKeywords(q, topK) });
});

// ─── List Documents ───────────────────────────────────────────────────────

router.get('/', (req: Request, res: Response) => {
  const filter: any = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.category) filter.category = req.query.category;
  if (req.query.parseStage) filter.parseStage = req.query.parseStage;
  if (req.query.tag) filter.tag = req.query.tag;

  const docs = listDocuments(filter).map(enrichRelations);
  res.json({ docs, total: docs.length });
});

// ─── Get Single Document ──────────────────────────────────────────────────

router.get('/:id', (req: Request, res: Response) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  res.json({ doc: enrichRelations(doc) });
});

// ─── Create Document ──────────────────────────────────────────────────────

router.post('/', (req: Request, res: Response) => {
  const { title, path: docPath, category, content, tags, sourceType, sourceUrl } = req.body;
  if (!title || !content) return res.status(400).json({ error: 'title and content required' });

  const doc = createDocument({
    id: req.body.id,
    title,
    path: docPath || `docs/${title.replace(/\s+/g, '-').toLowerCase()}.md`,
    category: category as DocCategory | null,
    content,
    tags: tags || [],
    sourceType: sourceType || 'manual',
    sourceUrl: sourceUrl || null,
  });

  res.status(201).json({ doc: enrichRelations(doc) });
});

// ─── Update Document ──────────────────────────────────────────────────────

router.put('/:id', (req: Request, res: Response) => {
  const patch: Partial<MdDocument> = {};
  const allowed = ['title', 'content', 'summary', 'category', 'status', 'parseStage', 'parseError', 'sourceUrl', 'tags', 'annotations'] as const;
  for (const key of allowed) {
    if (req.body[key] !== undefined) (patch as any)[key] = req.body[key];
  }

  const doc = updateDocument(req.params.id, patch);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  res.json({ doc: enrichRelations(doc) });
});

// ─── Delete Document ──────────────────────────────────────────────────────

router.delete('/:id', (req: Request, res: Response) => {
  deleteDocument(req.params.id);
  res.json({ success: true });
});

// ─── Add Relationship ─────────────────────────────────────────────────────

router.post('/:id/relate', (req: Request, res: Response) => {
  const { toDocId, relation, note } = req.body;
  if (!toDocId) return res.status(400).json({ error: 'toDocId required' });

  addRelationship(req.params.id, toDocId, relation, note);
  const doc = getDocument(req.params.id);
  res.json({ doc: doc ? enrichRelations(doc) : null });
});

router.get('/:id/relations', (req: Request, res: Response) => {
  res.json({ relations: getRelatedDocs(req.params.id) });
});

// ─── AI Summary ───────────────────────────────────────────────────────────

router.post('/:id/summarize', async (req: Request, res: Response) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  try {
    // Mark as parsing
    updateDocument(doc.id, { parseStage: 'summarizing' });

    const result = await callLlm({
      systemInstruction: SUMMARY_PROMPT,
      prompt: doc.content.slice(0, 30000),  // cap at 30k chars
      model: req.body.model || process.env.SELECTED_MODEL || 'gpt-4o-mini',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          abstract: { type: 'string' },
          keyPoints: { type: 'array', items: { type: 'string' } },
          topicTags: { type: 'array', items: { type: 'string' } },
          language: { type: 'string' },
          estimatedReadTime: { type: 'number' },
        },
        required: ['abstract'],
      },
    });

    const parsed = extractJson(result.text) as any;
    if (!parsed) {
      return res.status(502).json({ error: 'LLM returned non-JSON response', raw: result.text.slice(0, 500) });
    }

    const summary = parsed.abstract || '';
    const tags = parsed.topicTags || doc.tags;

    const updated = updateDocument(doc.id, {
      summary,
      parseStage: 'summary_generated' as any,
      status: 'parsed',
      tags: tags.length > 0 ? tags : doc.tags,
    });

    res.json({ doc: updated ? enrichRelations(updated) : null, llmProvider: result.provider });
  } catch (err: any) {
    updateDocument(doc.id, { parseStage: 'error', parseError: err.message });
    res.status(500).json({ error: err.message });
  }
});

// ─── Import from URL ──────────────────────────────────────────────────────

router.post('/import-url', async (req: Request, res: Response) => {
  const { url, category, tags } = req.body;
  if (!url) return res.status(400).json({ error: 'url required' });

  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AssetsBackend/1.0' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);

    const html = await response.text();
    const markdown = td.turndown(html);
    const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || url;

    const docPath = `docs/imported/${slugify(title)}.md`;
    const doc = createDocument({
      title,
      path: docPath,
      category: (category as DocCategory) || null,
      content: markdown,
      tags: tags || [],
      sourceType: 'url',
      sourceUrl: url,
      status: 'pending',
    });

    res.status(201).json({ doc: enrichRelations(doc) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── File Upload → Document ───────────────────────────────────────────────

// NOTE: For file upload support, add multer middleware:
//   import multer from 'multer';
//   const upload = multer({ dest: 'uploads/' });
//   router.post('/upload', upload.single('file'), async (req, res) => { ... });
//
// The handler would read the file, convert to markdown (if needed),
// and call createDocument() with the content.

// ─── Helpers ──────────────────────────────────────────────────────────────

function enrichRelations(doc: MdDocument): MdDocument & { relatedDocIds: string[] } {
  return { ...doc, relatedDocIds: resolveRelatedIds(doc.id) };
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
}

export default router;
