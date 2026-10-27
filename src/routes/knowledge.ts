/**
 * Knowledge Base / RAG / Collector API routes.
 * Mounted at /api/knowledge, /api/rag, /api/collector from server.ts.
 */
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';

const router = express.Router();

// File upload config
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads', 'knowledge');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max
  fileFilter: (_req, file, cb) => {
    const allowed = ['.pdf', '.docx', '.txt', '.md'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`不支持的文件类型: ${ext}。支持: ${allowed.join(', ')}`));
    }
  },
});

// Dynamically loaded dependencies (ESM-safe)
let kb: any, docManager: any, collector: any, retriever: any, fileParser: any;

async function ensureLoaded() {
  if (!kb) {
    kb = await import('../db/sqlite');
    docManager = await import('../knowledge/docManager');
    collector = await import('../knowledge/collector');
    retriever = await import('../rag/retriever');
    fileParser = await import('../knowledge/fileParser');
  }
}

function safeJsonParse(json: string | null | undefined, fallback: any): any {
  if (!json) return fallback;
  try { return JSON.parse(json); } catch { return fallback; }
}

// ─── Knowledge API ──────────────────────────────────────────────────────────

router.get('/docs', async (req, res) => {
  await ensureLoaded();
  const filter: any = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.category) filter.category = req.query.category;
  const docs = kb.listKnowledgeDocs(filter);
  res.json({ docs: docs.map((d: any) => ({ ...d, tags: safeJsonParse(d.tags, []), annotations: safeJsonParse(d.annotations, []), relatedDocIds: safeJsonParse(d.relatedDocIds, []) })) });
});

router.get('/docs/:id', async (req, res) => {
  await ensureLoaded();
  const doc = kb.getKnowledgeDoc(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Not found' });
  res.json({ doc: { ...doc, tags: safeJsonParse(doc.tags, []), annotations: safeJsonParse(doc.annotations, []), relatedDocIds: safeJsonParse(doc.relatedDocIds, []) } });
});

router.post('/docs', async (req, res) => {
  await ensureLoaded();
  try {
    const { title, path: docPath, category, content, source, sourceUrl, tags } = req.body;
    if (!title || !content) return res.status(400).json({ error: 'title and content required' });
    const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const doc = kb.createKnowledgeDoc({ id: docId, title, path: docPath || `docs/${title.replace(/\s+/g, '-')}.md`, category, content, source, sourceUrl, tags, status: 'active' });
    res.status(201).json({ doc: { ...doc, tags: safeJsonParse(doc.tags, []), annotations: safeJsonParse(doc.annotations, []), relatedDocIds: safeJsonParse(doc.relatedDocIds, []) } });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.put('/docs/:id', async (req, res) => {
  await ensureLoaded();
  const patch = req.body;
  kb.updateKnowledgeDoc(req.params.id, patch);
  const doc = kb.getKnowledgeDoc(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Not found' });
  res.json({ doc: { ...doc, tags: safeJsonParse(doc.tags, []), annotations: safeJsonParse(doc.annotations, []), relatedDocIds: safeJsonParse(doc.relatedDocIds, []) } });
});

router.delete('/docs/:id', async (req, res) => {
  await ensureLoaded();
  kb.deleteKnowledgeDoc(req.params.id);
  res.json({ success: true });
});

router.post('/docs/:id/annotate', async (req, res) => {
  await ensureLoaded();
  const { text, note } = req.body;
  if (!text || !note) return res.status(400).json({ error: 'text and note required' });
  const doc = kb.getKnowledgeDoc(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Not found' });
  const annotations = safeJsonParse(doc.annotations, []);
  annotations.push({ id: `ann_${Date.now()}`, text, note, createdAt: new Date().toISOString() });
  kb.updateKnowledgeDoc(req.params.id, { annotations });
  res.json({ success: true, annotations });
});

router.post('/docs/:id/relate', async (req, res) => {
  await ensureLoaded();
  const { relatedDocIds } = req.body;
  if (!Array.isArray(relatedDocIds)) return res.status(400).json({ error: 'relatedDocIds array required' });
  kb.updateKnowledgeDoc(req.params.id, { relatedDocIds });
  res.json({ success: true });
});

router.post('/docs/:id/summarize', async (req, res) => {
  await ensureLoaded();
  const result = await collector.generateSummary(req.params.id);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ summary: result.summary });
});

router.get('/categories', async (req, res) => {
  await ensureLoaded();
  const cats = kb.listKnowledgeCategories();
  const tree = docManager.buildCategoryTree();
  res.json({ categories: cats, tree });
});

router.post('/categories', async (req, res) => {
  await ensureLoaded();
  const { name, parentPath, description, sortOrder } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const id = `cat_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  kb.createKnowledgeCategory({ id, name, parentPath, description, sortOrder });
  res.status(201).json({ success: true, id });
});

router.delete('/categories/:id', async (req, res) => {
  await ensureLoaded();
  kb.deleteKnowledgeCategory(req.params.id);
  res.json({ success: true });
});

router.get('/stats', async (req, res) => {
  await ensureLoaded();
  res.json(kb.getKnowledgeStats());
});

router.get('/scan', async (req, res) => {
  await ensureLoaded();
  const files = docManager.scanDocsForNew();
  res.json({ files });
});

// ─── RAG API ────────────────────────────────────────────────────────────────

router.post('/rag/search', async (req, res) => {
  await ensureLoaded();
  try {
    const result = await retriever.searchRag(req.body);
    res.json(result);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post('/rag/chat', async (req, res) => {
  await ensureLoaded();
  try {
    const result = await retriever.chatWithRag(req.body);
    res.json(result);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get('/rag/recommend/:docId', async (req, res) => {
  await ensureLoaded();
  try {
    const results = await retriever.recommendSimilarDocs(req.params.docId);
    res.json({ docs: results });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post('/rag/rebuild', async (req, res) => {
  await ensureLoaded();
  try {
    const result = await collector.scanAndIngest();
    res.json(result);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ─── Collector API ──────────────────────────────────────────────────────────

router.post('/collector/fetch', async (req, res) => {
  await ensureLoaded();
  const { url, category, tags } = req.body;
  if (!url) return res.status(400).json({ error: 'url required' });
  const result = await collector.saveUrlAsMd(url, category, tags);
  if (result.error) return res.status(400).json({ error: result.error });
  await collector.ingestDocument(result.docId);
  res.json(result);
});

router.post('/collector/watch', async (req, res) => {
  await ensureLoaded();
  const { action } = req.body;
  if (action === 'start') {
    collector.startFileWatcher();
    res.json({ success: true, status: collector.getWatcherStatus() });
  } else if (action === 'stop') {
    collector.stopFileWatcher();
    res.json({ success: true, status: collector.getWatcherStatus() });
  } else {
    res.status(400).json({ error: 'action must be start or stop' });
  }
});

router.get('/collector/watch/status', async (req, res) => {
  await ensureLoaded();
  res.json(collector.getWatcherStatus());
});

router.post('/collector/scan', async (req, res) => {
  await ensureLoaded();
  const result = await collector.scanAndIngest();
  res.json(result);
});

router.post('/knowledge/ingest/:id', async (req, res) => {
  await ensureLoaded();
  const result = await collector.ingestDocument(req.params.id);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ chunks: result.chunks });
});

// ─── File Upload API ──────────────────────────────────────────────────────

router.post('/upload', upload.single('file'), async (req, res) => {
  await ensureLoaded();
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: '没有上传文件' });

    const { category, tags: tagsStr } = req.body;
    const tags = tagsStr ? tagsStr.split(',').map((t: string) => t.trim()).filter(Boolean) : [];

    // Parse file to Markdown
    const { title, content } = await fileParser.parseFile(file.path);

    // Generate unique path
    const slug = title
      .toLowerCase()
      .replace(/[^\w\s一-鿿-]/g, '')
      .replace(/\s+/g, '-')
      .substring(0, 80);
    const timestamp = Date.now();
    const docPath = `docs/${slug}_${timestamp}.md`;

    // Check if doc already exists
    const existing = kb.getKnowledgeDocByPath(docPath);
    let docId: string;

    if (existing) {
      docId = existing.id;
      kb.updateKnowledgeDoc(docId, { content, title, source: 'file', sourceUrl: null });
    } else {
      docId = `doc_${timestamp}_${Math.random().toString(36).substring(2, 9)}`;
      kb.createKnowledgeDoc({
        id: docId,
        title,
        path: docPath,
        category: category || null,
        content,
        source: 'file',
        sourceUrl: null,
        tags,
        status: 'active',
      });
    }

    // Ingest: chunk + embed
    const ingestResult = await collector.ingestDocument(docId);

    // Clean up uploaded file
    try { fs.unlinkSync(file.path); } catch {}

    res.json({
      docId,
      title,
      path: docPath,
      chunks: ingestResult.chunks,
      ingestError: ingestResult.error,
    });
  } catch (e: any) {
    // Clean up on error
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
    res.status(500).json({ error: e.message });
  }
});

// Batch upload
router.post('/upload/batch', upload.array('files', 10), async (req, res) => {
  await ensureLoaded();
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files || files.length === 0) return res.status(400).json({ error: '没有上传文件' });

  const { category, tags: tagsStr } = req.body;
  const tags = tagsStr ? tagsStr.split(',').map((t: string) => t.trim()).filter(Boolean) : [];
  const results: Array<{ docId: string; title: string; error?: string }> = [];

  for (const file of files) {
    try {
      const { title, content } = await fileParser.parseFile(file.path);
      const slug = title.toLowerCase().replace(/[^\w\s一-鿿-]/g, '').replace(/\s+/g, '-').substring(0, 80);
      const docPath = `docs/${slug}_${Date.now()}_${Math.random().toString(36).substring(2, 5)}.md`;
      const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

      kb.createKnowledgeDoc({
        id: docId, title, path: docPath, category: category || null,
        content, source: 'file', tags, status: 'active',
      });

      const ingestResult = await collector.ingestDocument(docId);
      try { fs.unlinkSync(file.path); } catch {}

      results.push({ docId, title, error: ingestResult.error });
    } catch (e: any) {
      results.push({ docId: '', title: file.originalname, error: e.message });
    }
  }

  res.json({ uploaded: results.length, results });
});

// POST /api/knowledge/from-collected — ingest a scraped-article item from the
// data-collection panel (collected_items already holds full content; no fetch
// needed) into the RAG knowledge base.
router.post('/from-collected', async (req, res) => {
  await ensureLoaded();
  const { itemId } = req.body || {};
  if (!itemId) return res.status(400).json({ error: 'itemId required' });

  const items = (kb.getCollectedItems?.() || []) as Array<{ id: string; source: string; title: string; content: string; timestamp: string }>;
  const item = items.find(i => i.id === itemId);
  if (!item) return res.status(404).json({ error: '采集条目不存在' });

  const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  kb.createKnowledgeDoc({
    id: docId,
    title: item.title,
    content: item.content,
    path: `collected/${encodeURIComponent(item.title.slice(0, 30))}.md`,
    source: 'collected',
    sourceUrl: null,
    category: '采集文章',
    tags: ['采集', item.source],
    status: 'active',
  });

  const ingestResult = await collector.ingestDocument(docId);
  res.json({ docId, title: item.title, chunks: ingestResult.chunks, ingestError: ingestResult.error });
});

export default router;
