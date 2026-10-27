/**
 * Story / Novel-writing workflow API routes.
 * Mounted from server.ts; carries its own multer upload setup since the
 * story workflow is the only consumer of file-upload parsing.
 */
import express from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import mammoth from 'mammoth';
import { UploadedFile } from '../types/storyFlow';
import { isInternalUrl } from '../safetyRules';
import {
  createStoryRun, getStoryRuns, getStoryRun, deleteStoryRun,
  createStoryNode, getStoryNodes,
  getStoryWorkflow, createStoryWorkflow, updateStoryWorkflow, deleteStoryWorkflow,
  getTechTemplates, getTechTemplateByKey, createTechTemplate, updateTechTemplate, deleteTechTemplate,
  getSetting, setSetting
} from '../db/sqlite';
import { callUnifiedLlm } from '../llm';

const router = express.Router();

// All story file writes are contained to the assets root. Client-supplied
// paths (save-chapter filename/workingDir, export-novel outputPath) are
// untrusted — path.join would otherwise allow "../../" traversal.
const STORY_OUTPUT_ROOT = path.resolve(process.cwd(), 'assets');

function resolveStoryOutputPath(...segments: string[]): string | null {
  const resolved = path.resolve(STORY_OUTPUT_ROOT, ...segments);
  if (resolved !== STORY_OUTPUT_ROOT && !resolved.startsWith(STORY_OUTPUT_ROOT + path.sep)) {
    return null;
  }
  return resolved;
}

// ─── File Upload Setup ────────────────────────────────────────────────────
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.txt';
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});

const ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.pdf', '.doc', '.docx']);
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, ALLOWED_EXTENSIONS.has(ext));
  }
});

/**
 * Extract text content from uploaded files based on file type.
 */
async function extractTextFromFile(filePath: string, mimeType: string): Promise<string> {
  if (mimeType.includes('text') || mimeType.includes('markdown')) {
    return fs.readFileSync(filePath, 'utf-8');
  }
  if (mimeType === 'application/pdf') {
    const pdf = await import('pdf-parse');
    // pdf-parse CJS export is at module.default or directly on module
    const pdfFn = (pdf as any).default || (pdf as any);
    const data = await pdfFn(fs.readFileSync(filePath));
    return data.text;
  }
  if (mimeType.includes('wordprocessingml') || mimeType.includes('msword')) {
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value;
  }
  // Fallback: try reading as text
  return fs.readFileSync(filePath, 'utf-8');
}

// ─── Story / Novel Writing Agent API ─────────────────────────────────────

router.get('/api/story/runs', (req, res) => {
  res.json({ runs: getStoryRuns() });
});

router.post('/api/story/runs', async (req, res) => {
  const { title, theme, selectedNodes } = req.body;
  if (!title || !theme) return res.status(400).json({ error: 'title and theme required' });

  const id = Math.random().toString(36).substring(2, 9);
  const now = new Date().toISOString();
  createStoryRun({ id, title, theme, status: 'draft', createdAt: now, updatedAt: now });

  const allNodes: string[] = selectedNodes || ['character', 'background', 'reference', 'story', 'chapter_outline', 'character_event', 'chapter_generate'];
  const order = allNodes;

  for (let i = 0; i < order.length; i++) {
    const nodeType = order[i];
    const deps = nodeType === 'character' || nodeType === 'background' || nodeType === 'reference'
      ? null : order.slice(0, i).find(n => true) || null;
    createStoryNode({ id: `${id}-${nodeType}`, runId: id, nodeType, status: 'pending', input: '', output: '', dependsOn: deps });
  }

  res.json({ id, title, theme, status: 'draft', nodes: getStoryNodes(id) });
});

router.get('/api/story/runs/:id', (req, res) => {
  const run = getStoryRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  res.json({ run, nodes: getStoryNodes(req.params.id) });
});

router.delete('/api/story/runs/:id', (req, res) => {
  deleteStoryRun(req.params.id);
  res.json({ success: true });
});

// ─── Workflow API ─────────────────────────────────────────────────────────

router.get('/api/story/runs/:id/workflow', (req, res) => {
  const wf = getStoryWorkflow(req.params.id);
  if (!wf) return res.json({ nodes: [], edges: [] });
  res.json({ nodes: JSON.parse(wf.nodes), edges: JSON.parse(wf.edges) });
});

router.put('/api/story/runs/:id/workflow', (req, res) => {
  const { nodes, edges } = req.body;
  const existing = getStoryWorkflow(req.params.id);
  if (existing) {
    updateStoryWorkflow(req.params.id, JSON.stringify(nodes), JSON.stringify(edges));
  } else {
    createStoryWorkflow(req.params.id, JSON.stringify(nodes), JSON.stringify(edges));
  }
  res.json({ success: true });
});

router.delete('/api/story/runs/:id/workflow', (req, res) => {
  deleteStoryWorkflow(req.params.id);
  res.json({ success: true });
});

/**
 * Extract plain text from HTML — strips tags, scripts, styles, and normalizes whitespace.
 * Used for fetching novel content from web pages.
 */
function htmlToPlainText(html: string, _url?: string): string {
  // Try to extract main content area for known novel sites
  if (_url?.includes('qidian.com')) {
    const m = html.match(/class="[^"]*read-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) html = m[1];
  }

  // Remove <script>, <style>, <noscript>, comments entirely
  html = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  html = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  html = html.replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  html = html.replace(/<!--[\s\S]*?-->/g, '');

  // Convert block-level tags to newlines before stripping
  const blockTags = /<\/?(?:p|div|h[1-6]|li|ul|ol|table|tr|td|th|section|article|header|footer|main|nav|aside|blockquote|pre|br|hr)[^>]*>/gi;
  html = html.replace(blockTags, '\n');

  // Strip remaining HTML tags
  html = html.replace(/<[^>]+>/g, '');

  // Decode common HTML entities
  html = html
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))
    .replace(/&#x([0-9a-f]+);/gi, (_, c) => String.fromCharCode(parseInt(c, 16)));

  // Normalize whitespace: collapse runs of spaces/tabs, trim lines, remove blank lines
  const lines = html.split('\n')
    .map(l => l.replace(/[ \t]+/g, ' ').trim())
    .filter(l => l.length > 0);

  return lines.join('\n').trim();
}

// Fetch URL content for story references
router.post('/api/story/fetch-url', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'url required' });

    // SSRF guard: this endpoint fetches arbitrary user-supplied URLs
    // server-side, so apply the same internal-network policy as agent tools.
    if (isInternalUrl(url)) {
      return res.status(400).json({ error: '禁止抓取内网/回环地址（SSRF 防护）' });
    }

    // First attempt: direct fetch
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36' }
    });
    if (!response.ok) throw new Error(`Failed to fetch: ${response.status}`);
    const html = await response.text();

    // Detect anti-bot probe pages (Tencent/Cloudflare/etc.)
    const isProbePage = /probe\.js|cloudflare|challenge-platform|__cf_chl/i.test(html)
      && !html.includes('read-content')
      && html.replace(/<[^>]+>/g, '').trim().length < 200;

    if (isProbePage) {
      // Fallback: use jina.ai reader which handles JS anti-bot
      try {
        const jinaRes = await fetch(`https://r.jina.ai/${url}`, {
          headers: { 'Accept': 'text/plain', 'X-Timeout': '15' }
        });
        if (jinaRes.ok) {
          const content = await jinaRes.text();
          // Strip jina's metadata headers (Title/URL/Published/Markdown Content:)
          let cleanContent = content.replace(/^(?:Title|URL Source|Published Time|Markdown Content|Content):[^\n]*\n?/gm, '').trim();
          // Remove Qidian trailing numbers (word counts / reading metrics appended to paragraphs)
          cleanContent = cleanContent.replace(/\s*\d+\n/g, '\n').trim();
          return res.json({ success: true, content: cleanContent.slice(0, 50000), sourceUrl: url });
        }
      } catch (jinaErr: any) {
        // jina failed, fall through to returning raw HTML with warning
      }
    }

    const content = htmlToPlainText(html, url);
    res.json({ success: true, content: content.slice(0, 50000), sourceUrl: url });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ─── File Upload ────────────────────────────────────────────────────────
router.post('/api/story/upload', upload.single('file'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'no file uploaded' });

    const textContent = await extractTextFromFile(file.path, file.mimetype);
    const uploadedFile: UploadedFile = {
      id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.originalname,
      size: file.size,
      path: file.filename,
      textContent: textContent.slice(0, 100000), // cap at 100KB
      mimeType: file.mimetype
    };

    res.json({ success: true, file: uploadedFile });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Per-Attribute Parse ────────────────────────────────────────────────
const ATTRIBUTE_PROMPTS: Record<string, string> = {
  style: '分析以下小说内容的故事风格（如文风、叙事手法、情感基调等），用中文描述。',
  characters: '提取以下小说中的所有人物，包括姓名、性格特征、人物关系等。用中文描述。',
  background: '分析以下小说的背景设定（时代背景、地理环境、社会环境等）。用中文描述。',
  map: '提取以下小说中的场景和地理位置信息，绘制地图/场景描述。用中文描述。',
  worldview: '分析以下小说的世界观/规则体系（魔法系统、社会等级、力量体系、物理法则等）。用中文描述。',
  timeline: '梳理以下小说的时间线/事件顺序（关键事件及其发生顺序）。用中文描述。',
  plot: '概括以下小说的情节概要（主要事件、冲突、转折、高潮等）。用中文描述。',
  settings: '提取以下小说中的特殊设定（独特规则、特殊物品、能力体系等）。用中文描述。',
};

router.post('/api/story/parse-attribute', async (req, res) => {
  const { textContent, attribute } = req.body;
  if (!textContent || !attribute) return res.status(400).json({ error: 'textContent and attribute required' });

  try {
    const model = getSetting('selectedModel', 'agnes-2.0-flash');
    const prompt = ATTRIBUTE_PROMPTS[attribute];
    if (!prompt) return res.status(400).json({ error: `unknown attribute: ${attribute}` });

    // Build context from already-parsed attributes (if provided)
    let contextStr = '';
    if (req.body.context) {
      const ctx = req.body.context as Record<string, string>;
      contextStr = '\n\n已解析的上下文（供参考）：\n' +
        Object.entries(ctx)
          .filter(([k]) => k !== attribute)
          .map(([k, v]) => `- ${k}: ${v.slice(0, 200)}`)
          .join('\n');
    }

    const result = await callUnifiedLlm({
      systemInstruction: `你是专业的小说分析助手。${prompt}`,
      prompt: `请分析以下小说内容：\n\n${textContent.slice(0, 20000)}${contextStr}`,
      model,
      schema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: `提取的${attribute}内容` }
        },
        required: ['content']
      }
    });

    let parsed;
    try { parsed = JSON.parse(result); } catch { parsed = { content: result.slice(0, 1000) }; }

    res.json({ success: true, attribute, content: parsed.content || result });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Parse novel content to extract attributes
router.post('/api/story/parse', async (req, res) => {
  const { content } = req.body;
  if (!content) return res.status(400).json({ error: 'content required' });

  try {
    const model = getSetting('selectedModel', 'agnes-2.0-flash');

    const result = await callUnifiedLlm({
      systemInstruction: `你是专业的小说分析助手。请分析以下小说内容，提取以下属性并以 JSON 格式返回：
{
  "style": "故事风格描述",
  "characters": "人物列表及特征",
  "background": "背景设定",
  "map": "地图/场景描述",
  "worldview": "世界观/规则",
  "timeline": "时间线/事件顺序",
  "plot": "情节概要",
  "settings": "特殊设定"
}
只返回 JSON，不要其他内容。`,
      prompt: `请分析以下小说内容：\n\n${content.slice(0, 20000)}`,
      model,
      schema: {
        type: 'object',
        properties: {
          style: { type: 'string' },
          characters: { type: 'string' },
          background: { type: 'string' },
          map: { type: 'string' },
          worldview: { type: 'string' },
          timeline: { type: 'string' },
          plot: { type: 'string' },
          settings: { type: 'string' }
        },
        required: ['style', 'characters', 'background']
      }
    });

    let parsed;
    try { parsed = JSON.parse(result); } catch { parsed = { style: result.slice(0, 500) }; }

    res.json({ success: true, parsedData: parsed });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Generate content based on project data
router.post('/api/story/generate', async (req, res) => {
  const { type, input, context } = req.body;
  if (!type || !input) return res.status(400).json({ error: 'type and input required' });

  try {
    const model = getSetting('selectedModel', 'agnes-2.0-flash');

    const prompts: Record<string, string> = {
      chapter_outline: '根据以下项目数据，生成章节大纲。每个章节包括：标题、主要内容、涉及人物、情节推进。',
      timeline: '根据以下项目数据，生成故事时间线。按时间顺序列出关键事件。',
      worldview: '根据以下项目数据，生成详细的世界观文档。包括规则、势力、地理、历史等。',
      character_sheet: '根据以下项目数据，生成详细的人物档案。包括外貌、性格、背景、关系等。',
      chapter: '根据以下大纲和设定，生成完整的章节正文。要求：1000-3000字，有对话有描写，语言流畅有画面感。'
    };

    const result = await callUnifiedLlm({
      systemInstruction: prompts[type] || '根据以下输入生成内容。',
      prompt: input.slice(0, 20000),
      model,
      schema: {
        type: 'object',
        properties: { output: { type: 'string' } },
        required: ['output']
      }
    });

    let output;
    try { output = JSON.parse(result).output || result; } catch { output = result; }

    res.json({ success: true, output });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Save chapter as MD file
router.post('/api/story/save-chapter', async (req, res) => {
  const { content, filename, workingDir } = req.body;
  if (!content || !filename) return res.status(400).json({ error: 'content and filename required' });

  try {
    // Basename the filename and contain the dir to STORY_OUTPUT_ROOT —
    // both values are client-supplied.
    const safeName = path.basename(String(filename));
    if (!safeName || safeName === '.' || safeName === '..') {
      return res.status(400).json({ error: 'invalid filename' });
    }
    const fullPath = resolveStoryOutputPath(workingDir || 'assets', safeName);
    if (!fullPath) return res.status(400).json({ error: 'path escapes the story output root' });
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    // Keep one generation of the previous draft — rewriting a chapter should
    // never silently destroy the version it replaces.
    try {
      if (fs.existsSync(fullPath)) fs.copyFileSync(fullPath, `${fullPath}.bak`);
    } catch { /* backup is best-effort */ }
    fs.writeFileSync(fullPath, content, 'utf8');
    res.json({ success: true, path: fullPath });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Execute Attribute (AI generation for intermediate nodes) ───────────
const ATTRIBUTE_PROMPTS_SERVER: Record<string, string> = {
  style: '请根据上游参考内容的风格特征，结合以下补充要求，生成精炼的风格描述：',
  characters: '请根据上游参考内容的人物设定，结合以下补充要求，生成人物描述：',
  background: '请根据上游参考内容的背景设定，结合以下补充要求，生成背景描述：',
  map: '请根据上游参考内容的地理信息，结合以下补充要求，生成地图/场景描述：',
  worldview: '请根据上游参考内容的规则体系，结合以下补充要求，生成世界观描述：',
  timeline: '请根据上游参考内容的事件顺序，结合以下补充要求，生成时间线描述：',
  plot: '请根据上游参考内容的情节概要，结合以下补充要求，生成情节描述：',
  settings: '请根据上游参考内容的特殊设定，结合以下补充要求，生成特殊设定描述：',
};
const ATTRIBUTE_LABELS_SERVER: Record<string, string> = {
  style: '风格', characters: '人物', background: '背景', map: '地图',
  worldview: '世界观', timeline: '时间线', plot: '情节', settings: '设定'
};

router.post('/api/story/execute-attribute', async (req, res) => {
  const { upstreamData, userInput, attribute } = req.body;
  if (!attribute) return res.status(400).json({ error: 'attribute required' });

  try {
    const model = getSetting('selectedModel', 'agnes-2.0-flash');
    const prompt = ATTRIBUTE_PROMPTS_SERVER[attribute];
    const fullInput = `${prompt}\n\n${upstreamData || ''}${userInput ? `用户补充：\n${userInput}` : ''}`;

    const result = await callUnifiedLlm({
      systemInstruction: `你是专业的小说创作助手。请根据上游参考内容和用户要求，生成精炼的${ATTRIBUTE_LABELS_SERVER[attribute] || attribute}描述。只输出内容，不要解释。`,
      prompt: fullInput, model,
      schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] }
    });

    let content = result;
    try { const j = JSON.parse(result); content = j.content || result; } catch {}

    res.json({ success: true, content });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Shared outline generation for execute-project and export-novel — one
// prompt, one schema, one parser instead of two drifting copies.
interface NovelChapter { number: number; title: string; summary: string; characters?: string; plotPoints?: string }

async function buildOutline(context: string, chapterCount: number, model: string): Promise<NovelChapter[]> {
  const outlineResult = await callUnifiedLlm({
    systemInstruction: '你是专业的小说策划师。请根据提供的设定，生成详细的章节大纲。',
    prompt: `${context}\n请生成 ${chapterCount} 章的详细大纲，每章包括：章节标题、主要内容概要、出场人物、情节要点。返回 JSON 格式：{"chapters": [{"number": 1, "title": "...", "summary": "...", "characters": "...", "plotPoints": "..."}]}`,
    model,
    schema: { type: 'object', properties: { chapters: { type: 'array', items: { type: 'object', properties: { number: { type: 'number' }, title: { type: 'string' }, summary: { type: 'string' }, characters: { type: 'string' }, plotPoints: { type: 'string' } }, required: ['number', 'title', 'summary'] } } }, required: ['chapters'] }
  });
  try { const j = JSON.parse(outlineResult); return j.chapters || []; } catch { return []; }
}

// ── Execute Project (generate full novel) ─────────────────────────────
router.post('/api/story/execute-project', async (req, res) => {
  const { attrData, chapterCount, wordsPerChapter, title } = req.body;
  if (!attrData || !chapterCount) return res.status(400).json({ error: 'attrData and chapterCount required' });

  try {
    const model = getSetting('selectedModel', 'agnes-2.0-flash');

    // Build context from attributes
    let context = `小说标题: ${title || '未命名'}\n`;
    context += `计划章节数: ${chapterCount} 章\n`;
    context += `每章字数: 约 ${wordsPerChapter} 字\n\n`;
    if (attrData.style) context += `【风格】${attrData.style}\n\n`;
    if (attrData.characters) context += `【人物】${attrData.characters}\n\n`;
    if (attrData.background) context += `【背景】${attrData.background}\n\n`;
    if (attrData.worldview) context += `【世界观】${attrData.worldview}\n\n`;
    if (attrData.plot) context += `【情节】${attrData.plot}\n\n`;
    if (attrData.timeline) context += `【时间线】${attrData.timeline}\n\n`;
    if (attrData.settings) context += `【设定】${attrData.settings}\n\n`;
    if (attrData.map) context += `【地图】${attrData.map}\n\n`;

    // Generate chapter outline first
    const chapters = await buildOutline(context, chapterCount, model);

    // Save outline to file
    const outputDir = path.join(process.cwd(), 'assets', 'novel_' + Date.now());
    fs.mkdirSync(outputDir, { recursive: true });

    const outlinePath = path.join(outputDir, 'outline.md');
    let outlineMd = `# ${title || '未命名小说'} - 章节大纲\n\n`;
    outlineMd += `共 ${chapterCount} 章，每章约 ${wordsPerChapter} 字\n\n`;
    for (const ch of (chapters)) {
      outlineMd += `## 第${ch.number}章 ${ch.title}\n\n`;
      outlineMd += `**概要**: ${ch.summary}\n\n`;
      if (ch.characters) outlineMd += `**人物**: ${ch.characters}\n\n`;
      if (ch.plotPoints) outlineMd += `**情节**: ${ch.plotPoints}\n\n`;
    }
    fs.writeFileSync(outlinePath, outlineMd, 'utf8');

    res.json({
      success: true,
      summary: `已生成 ${chapterCount} 章大纲，保存在 ${outputDir}`,
      outputPath: outputDir,
      outline: chapters
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Export Novel (background job + progress polling) ─────────────────────

interface NovelExportJob {
  id: string;
  status: 'running' | 'completed' | 'failed';
  totalChapters: number;
  generatedChapters: number[];
  currentChapter: number | null;
  outputPath: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const novelExportJobs = new Map<string, NovelExportJob>();
const MAX_NOVEL_EXPORT_JOBS = 20;
const NOVEL_JOB_INDEX_KEY = 'novelJobIndex';

function persistNovelJob(job: NovelExportJob): void {
  try {
    setSetting(`novelJob_${job.id}`, JSON.stringify(job));
    const ids = JSON.parse(getSetting(NOVEL_JOB_INDEX_KEY, '[]')) as string[];
    if (!ids.includes(job.id)) {
      ids.push(job.id);
      // Bound the index the same way the memory map is bounded.
      while (ids.length > MAX_NOVEL_EXPORT_JOBS * 2) ids.shift();
      setSetting(NOVEL_JOB_INDEX_KEY, JSON.stringify(ids));
    }
  } catch { /* persistence is best-effort */ }
}

function rememberNovelJob(job: NovelExportJob): void {
  novelExportJobs.set(job.id, job);
  persistNovelJob(job);
  // Evict oldest finished jobs beyond the cap
  const finished = [...novelExportJobs.values()]
    .filter(j => j.status !== 'running')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  while (finished.length > MAX_NOVEL_EXPORT_JOBS) {
    const oldest = finished.shift();
    if (oldest) novelExportJobs.delete(oldest.id);
  }
}

/**
 * Hydrate jobs persisted by a previous process. Any job that was mid-run when
 * the server died is marked failed — the export loop is gone — but the client
 * sees a real terminal state instead of polling a 404 forever, and re-export
 * skips already-generated chapters.
 */
function loadPersistedNovelJobs(): void {
  try {
    const ids = JSON.parse(getSetting(NOVEL_JOB_INDEX_KEY, '[]')) as string[];
    for (const id of ids) {
      const raw = getSetting(`novelJob_${id}`, '');
      if (!raw) continue;
      try {
        const job = JSON.parse(raw) as NovelExportJob;
        if (job.status === 'running') {
          job.status = 'failed';
          job.error = '服务器重启导致任务中断。重新导出会自动跳过已生成的章节。';
          job.finishedAt = job.finishedAt || new Date().toISOString();
          persistNovelJob(job);
        }
        novelExportJobs.set(job.id, job);
      } catch { /* corrupt entry — skip */ }
    }
  } catch { /* no index yet */ }
}
loadPersistedNovelJobs();

router.get('/api/story/export-novel/:jobId', (req, res) => {
  const job = novelExportJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Export job not found' });
  res.json(job);
});

router.post('/api/story/export-novel', (req, res) => {
  const { attrData, outline, chapterCount, wordsPerChapter, title, outputPath } = req.body;
  if (!outputPath) return res.status(400).json({ error: 'outputPath required' });

  const job: NovelExportJob = {
    id: `novel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    status: 'running',
    totalChapters: 0,
    generatedChapters: [],
    currentChapter: null,
    outputPath: null,
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null
  };
  rememberNovelJob(job);

  // Run in the background — chapter generation takes minutes; the client
  // polls GET /api/story/export-novel/:jobId for progress.
  void runNovelExport(job, { attrData, outline, chapterCount, wordsPerChapter, title, outputPath })
    .catch((e: any) => {
      job.status = 'failed';
      job.error = e?.message || String(e);
      job.finishedAt = new Date().toISOString();
      persistNovelJob(job);
    });

  res.status(202).json({ jobId: job.id, status: job.status });
});

interface NovelExportParams {
  attrData?: Record<string, string>;
  outline?: { chapters?: Array<{ number: number; title: string; summary: string; characters?: string; plotPoints?: string }> };
  chapterCount?: number;
  wordsPerChapter?: number;
  title?: string;
  outputPath: string;
}

// ─── Chapter continuity ledger (recaps + foreshadowing) ───────────────────
// Whole-book generation injects the last 3 chapter recaps and the outstanding
// foreshadowing list into every next chapter prompt; each chapter's recap is
// produced by the same LLM call (no extra requests). The ledger lives in
// continuity.json next to the chapters so interrupted exports resume with
// continuity intact.

interface NovelContinuityEntry {
  number: number;
  title: string;
  /** 50-100 字本章事件概括（同一次生成中顺带产出） */
  recap?: string;
  /** 本章新增伏笔 */
  foreshadowing?: string[];
}

const CONTINUITY_FILE = 'continuity.json';

function loadContinuity(fullDir: string): Map<number, NovelContinuityEntry> {
  try {
    const raw = fs.readFileSync(path.join(fullDir, CONTINUITY_FILE), 'utf8');
    const list = JSON.parse(raw) as NovelContinuityEntry[];
    return new Map(list.filter(e => e && typeof e.number === 'number').map(e => [e.number, e]));
  } catch {
    return new Map();
  }
}

function saveContinuity(fullDir: string, ledger: Map<number, NovelContinuityEntry>): void {
  try {
    fs.writeFileSync(
      path.join(fullDir, CONTINUITY_FILE),
      JSON.stringify([...ledger.values()].sort((a, b) => a.number - b.number), null, 2),
      'utf8'
    );
  } catch { /* best effort */ }
}

/** Recaps + outstanding foreshadowing to inject into the prompt for chapter `upToNumber`. (exported for tests) */
export function buildContinuityBlock(ledger: Map<number, NovelContinuityEntry>, upToNumber: number): string {
  const earlier = [...ledger.values()].filter(e => e.number < upToNumber).sort((a, b) => b.number - a.number);
  const recent = earlier.filter(e => e.recap).slice(0, 3).reverse();
  const foreshadowing = earlier.flatMap(e => (Array.isArray(e.foreshadowing) ? e.foreshadowing : [])).slice(0, 10);
  if (recent.length === 0 && foreshadowing.length === 0) return '';
  const parts: string[] = [];
  if (recent.length > 0) {
    parts.push(`【前情摘要（保持情节与人设连续）】\n${recent.map(e => `第${e.number}章：${e.recap}`).join('\n')}`);
  }
  if (foreshadowing.length > 0) {
    parts.push(`【未回收伏笔（保持一致，适时回收，不要重复埋设）】\n${foreshadowing.map(f => `- ${f}`).join('\n')}`);
  }
  return `\n\n${parts.join('\n\n')}`;
}

async function runNovelExport(job: NovelExportJob, params: NovelExportParams): Promise<void> {
  const { attrData, outline, chapterCount, wordsPerChapter, title, outputPath } = params;

  try {
    const model = getSetting('selectedModel', 'agnes-2.0-flash');

    // The client echoes back a server-generated path; treat it as untrusted
    // and contain it under the story output root regardless.
    const fullDir = resolveStoryOutputPath(outputPath.startsWith('/') ? path.relative(STORY_OUTPUT_ROOT, outputPath) : outputPath);
    if (!fullDir) {
      job.status = 'failed';
      job.error = 'outputPath escapes the story output root';
      job.finishedAt = new Date().toISOString();
      persistNovelJob(job);
      return;
    }
    fs.mkdirSync(fullDir, { recursive: true });
    job.outputPath = fullDir;

    // Build context from attributes
    let context = `小说标题: ${title || '未命名'}\n共 ${chapterCount || 10} 章，每章约 ${wordsPerChapter || 2000} 字\n\n`;
    if (attrData?.style) context += `【风格】${attrData.style}\n\n`;
    if (attrData?.characters) context += `【人物】${attrData.characters}\n\n`;
    if (attrData?.background) context += `【背景】${attrData.background}\n\n`;
    if (attrData?.worldview) context += `【世界观】${attrData.worldview}\n\n`;
    if (attrData?.plot) context += `【情节】${attrData.plot}\n\n`;
    if (attrData?.timeline) context += `【时间线】${attrData.timeline}\n\n`;
    if (attrData?.settings) context += `【设定】${attrData.settings}\n\n`;
    if (attrData?.map) context += `【地图】${attrData.map}\n\n`;

    const chapters = outline?.chapters || (outline as any) || [];

    // If no outline provided, generate one first
    let chaptersToUse = chapters;
    if (chaptersToUse.length === 0 && attrData) {
      chaptersToUse = await buildOutline(context, chapterCount || 10, model);
    }
    job.totalChapters = chaptersToUse.length;

    // Save outline
    const outlinePath = path.join(fullDir, 'outline.md');
    let outlineMd = `# ${title || '未命名小说'} - 章节大纲\n\n共 ${chapterCount || chaptersToUse.length} 章，每章约 ${wordsPerChapter || 2000} 字\n\n`;
    for (const ch of chaptersToUse) {
      outlineMd += `## 第${ch.number}章 ${ch.title}\n\n`;
      outlineMd += `**概要**: ${ch.summary}\n\n`;
      if (ch.characters) outlineMd += `**人物**: ${ch.characters}\n\n`;
      if (ch.plotPoints) outlineMd += `**情节**: ${ch.plotPoints}\n\n`;
    }
    fs.writeFileSync(outlinePath, outlineMd, 'utf8');

    // Generate chapters
    const chaptersDir = path.join(fullDir, 'chapters');
    fs.mkdirSync(chaptersDir, { recursive: true });
    const continuity = loadContinuity(fullDir);

    let allContent = `# ${title || '未命名小说'}\n\n`;

    for (const ch of chaptersToUse) {
      const chapterFile = `chapter_${String(ch.number).padStart(2, '0')}_${ch.title}.md`;
      const chapterPath = path.join(chaptersDir, chapterFile);
      job.currentChapter = ch.number;

      // Skip if chapter already exists (resume support)
      if (fs.existsSync(chapterPath)) {
        const existingContent = fs.readFileSync(chapterPath, 'utf8');
        allContent += `\n\n${existingContent}\n\n---\n`;
        // Chapters from an older (pre-continuity) run still get a ledger
        // entry so resumed exports keep the bookkeeping complete.
        if (!continuity.has(ch.number)) {
          continuity.set(ch.number, { number: ch.number, title: ch.title });
        }
        job.generatedChapters.push(ch.number);
        continue;
      }

      try {
        const chapterPrompt = `${context}${buildContinuityBlock(continuity, ch.number)}\n\n章节大纲：\n第${ch.number}章 ${ch.title}\n概要: ${ch.summary}\n人物: ${ch.characters || ''}\n情节要点: ${ch.plotPoints || ''}\n\n请根据以上设定和大纲，撰写第${ch.number}章的完整正文。要求：约${wordsPerChapter || 2000}字，有对话有描写，语言流畅有画面感。content 字段只放章节正文，不要解释。另请用 recap 字段以 50-100 字概括本章关键事件与结局状态，用 foreshadowing 数组列出本章新埋设的伏笔（没有则为空数组）。`;

        // One automatic retry — a transient LLM failure should not leave a
        // permanent hole in the novel (resume re-runs also recover, but this
        // saves a manual second pass).
        let result: string | null = null;
        for (let attempt = 1; attempt <= 2 && !result; attempt++) {
          try {
            result = await callUnifiedLlm({
              systemInstruction: '你是专业的小说作家。请根据提供的大纲和设定，撰写高质量的章节正文。',
              prompt: chapterPrompt,
              model,
              schema: {
                type: 'object',
                properties: {
                  content: { type: 'string' },
                  recap: { type: 'string' },
                  foreshadowing: { type: 'array', items: { type: 'string' } },
                },
                required: ['content'],
              }
            });
          } catch (attemptErr: any) {
            if (attempt >= 2) throw attemptErr;
            console.warn(`[export-novel] Chapter ${ch.number} attempt ${attempt} failed, retrying:`, attemptErr?.message?.slice(0, 120));
            await new Promise(r => setTimeout(r, 2000));
          }
        }

        let chapterContent = result!;
        let parsed: any = null;
        try { parsed = JSON.parse(result!); chapterContent = parsed.content || result!; } catch {}
        // Persist this chapter's recap + new foreshadowing for later chapters.
        const entry: NovelContinuityEntry = { number: ch.number, title: ch.title };
        if (parsed && typeof parsed.recap === 'string' && parsed.recap.trim()) {
          entry.recap = parsed.recap.trim().slice(0, 200);
        }
        if (parsed && Array.isArray(parsed.foreshadowing)) {
          entry.foreshadowing = parsed.foreshadowing.map(String).filter(Boolean).slice(0, 5);
        }
        continuity.set(ch.number, entry);
        saveContinuity(fullDir, continuity);

        fs.writeFileSync(chapterPath, `# 第${ch.number}章 ${ch.title}\n\n${chapterContent}`, 'utf8');
        allContent += `\n\n# 第${ch.number}章 ${ch.title}\n\n${chapterContent}\n\n---\n`;
        job.generatedChapters.push(ch.number);
        persistNovelJob(job); // per-chapter progress survives restarts
      } catch (e: any) {
        console.error(`[export-novel] Chapter ${ch.number} failed:`, e.message);
        // Continue with remaining chapters instead of failing entirely
      }
    }
    job.currentChapter = null;

    // Save combined novel (always write, even if partial)
    const novelPath = path.join(fullDir, 'novel.md');
    fs.writeFileSync(novelPath, allContent, 'utf8');

    job.status = 'completed';
    job.finishedAt = new Date().toISOString();
    persistNovelJob(job);
  } catch (e: any) {
    job.status = 'failed';
    job.error = e?.message || String(e);
    job.finishedAt = new Date().toISOString();
    persistNovelJob(job);
  }
}

// ─── Tech Templates API ────────────────────────────────────────────────
router.get('/api/tech-templates', (req, res) => {
  res.json({ templates: getTechTemplates() });
});

router.get('/api/tech-templates/:key', (req, res) => {
  const tpl = getTechTemplateByKey(req.params.key);
  if (!tpl) return res.status(404).json({ error: 'Template not found' });
  res.json({ template: tpl });
});

router.post('/api/tech-templates', (req, res) => {
  const { name, templateKey, prompt } = req.body;
  if (!name || !templateKey || !prompt) return res.status(400).json({ error: 'name, templateKey, and prompt required' });
  const tpl = createTechTemplate({ name, templateKey, prompt, isDefault: false });
  res.status(201).json({ template: tpl });
});

router.put('/api/tech-templates/:id', (req, res) => {
  const { name, templateKey, prompt, isDefault } = req.body;
  const patch: any = {};
  if (name !== undefined) patch.name = name;
  if (templateKey !== undefined) patch.templateKey = templateKey;
  if (prompt !== undefined) patch.prompt = prompt;
  if (isDefault !== undefined) patch.isDefault = isDefault;
  updateTechTemplate(req.params.id, patch);
  const tpl = getTechTemplates().find(t => t.id === req.params.id);
  if (!tpl) return res.status(404).json({ error: 'Template not found' });
  res.json({ template: tpl });
});

router.delete('/api/tech-templates/:id', (req, res) => {
  deleteTechTemplate(req.params.id);
  res.json({ success: true });
});

export default router;
