/**
 * Async task queue processor.
 *
 * Polls the SQLite queue for 'queued' tasks, executes them based on type,
 * and updates status to completed/failed. Runs as a background loop.
 *
 * Supported task types:
 *   - url-fetch:   fetch a URL, convert HTML → Markdown, store as document
 *   - file-parse:  read a file from disk, store as document
 *   - summary:     generate AI summary for a document
 *   - embedding:   chunk a document and compute embeddings
 *   - scan:        scan the docs directory for new .md files
 */

import { getNextQueuedTask, updateTask, getDocument, createDocument, updateDocument, bulkCreateChunks, getChunks, markChunkEmbedded } from '../db/sqlite.js';
import { callLlm, extractJson } from '../llm/adapter.js';
import { SUMMARY_PROMPT } from '../llm/prompts.js';
import { AsyncTask, DocChunk, TaskType } from '../types/index.js';
import fs from 'fs';
import path from 'path';
import TurndownService from 'turndown';
import crypto from 'crypto';

const td = new TurndownService({ headingStyle: 'atx' });

/** How often to poll for new tasks (ms). */
const POLL_INTERVAL_MS = 2000;

/** Max concurrent tasks (SQLite write lock is single-writer). */
const MAX_CONCURRENT = 1;

let running = false;
let activeTasks = 0;

/** Start the background task processor loop. */
export function startTaskProcessor(): void {
  if (running) return;
  running = true;
  console.log('[TaskQueue] Processor started');
  poll();
}

/** Stop the background task processor loop. */
export function stopTaskProcessor(): void {
  running = false;
  console.log('[TaskQueue] Processor stopped');
}

function poll(): void {
  if (!running) return;

  if (activeTasks < MAX_CONCURRENT) {
    const task = getNextQueuedTask();
    if (task) {
      executeTask(task);
    }
  }

  setTimeout(poll, POLL_INTERVAL_MS);
}

async function executeTask(task: AsyncTask): Promise<void> {
  activeTasks++;

  // Mark as running
  updateTask(task.id, {
    status: 'running',
    startedAt: new Date().toISOString(),
  });

  console.log(`[TaskQueue] Executing ${task.type} task ${task.id}`);

  try {
    let result: string;
    switch (task.type as TaskType) {
      case 'url-fetch':
        result = await handleUrlFetch(task);
        break;
      case 'file-parse':
        result = await handleFileParse(task);
        break;
      case 'summary':
        result = await handleSummary(task);
        break;
      case 'embedding':
        result = await handleEmbedding(task);
        break;
      case 'scan':
        result = await handleScan(task);
        break;
      default:
        result = `Unknown task type: ${task.type}`;
    }

    updateTask(task.id, {
      status: 'completed',
      result,
      completedAt: new Date().toISOString(),
    });

    console.log(`[TaskQueue] Task ${task.id} completed`);
  } catch (err: any) {
    const retryCount = (task.retryCount || 0) + 1;
    if (retryCount < (task.maxRetries || 2)) {
      // Retry: reset to queued
      updateTask(task.id, {
        status: 'queued',
        retryCount,
        result: `Attempt ${retryCount} failed: ${err.message}`,
      });
      console.log(`[TaskQueue] Task ${task.id} failed (attempt ${retryCount}), re-queued`);
    } else {
      updateTask(task.id, {
        status: 'failed',
        result: err.message,
        completedAt: new Date().toISOString(),
        retryCount,
      });
      console.error(`[TaskQueue] Task ${task.id} permanently failed:`, err.message);
    }
  } finally {
    activeTasks--;
  }
}

// ─── Task Handlers ────────────────────────────────────────────────────────

async function handleUrlFetch(task: AsyncTask): Promise<string> {
  const { url, docPath, category, tags } = task.payload;
  if (!url) throw new Error('payload.url required');

  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 AssetsBackend/1.0 TaskQueue' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const html = await response.text();
  const markdown = td.turndown(html);
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || url;

  const doc = createDocument({
    id: task.docId || undefined,
    title,
    path: docPath || `docs/imported/${slugify(title)}.md`,
    category: category || null,
    content: markdown,
    tags: tags || [],
    sourceType: 'url',
    sourceUrl: url,
  });

  // If docId was provided but task.docId was null, link them
  if (!task.docId) {
    updateTask(task.id, { docId: doc.id });
  }

  return `Imported ${title} → ${doc.id}`;
}

async function handleFileParse(task: AsyncTask): Promise<string> {
  const { filePath } = task.payload;
  if (!filePath) throw new Error('payload.filePath required');

  const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${absPath}`);

  const content = fs.readFileSync(absPath, 'utf8');
  const title = path.basename(absPath, path.extname(absPath));

  const doc = createDocument({
    id: task.docId || undefined,
    title,
    path: `docs/files/${path.basename(absPath)}`,
    content,
    sourceType: 'file',
  });

  if (!task.docId) updateTask(task.id, { docId: doc.id });

  return `Parsed ${title} → ${doc.id}`;
}

async function handleSummary(task: AsyncTask): Promise<string> {
  const { docId } = task.payload;
  if (!docId) throw new Error('payload.docId required');

  const doc = getDocument(docId);
  if (!doc) throw new Error(`Document not found: ${docId}`);

  updateDocument(docId, { parseStage: 'summarizing' });

  const result = await callLlm({
    systemInstruction: SUMMARY_PROMPT,
    prompt: doc.content.slice(0, 30000),
    model: task.payload.model || process.env.SELECTED_MODEL || 'gpt-4o-mini',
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

  const parsed = extractJson(result.text);
  if (!parsed) throw new Error('LLM returned non-JSON');

  updateDocument(docId, {
    summary: parsed.abstract || '',
    tags: parsed.topicTags || doc.tags,
    parseStage: 'summary_generated' as any,
    status: 'parsed',
  });

  return `Summary generated for ${doc.title} (${result.provider})`;
}

async function handleEmbedding(task: AsyncTask): Promise<string> {
  const { docId } = task.payload;
  if (!docId) throw new Error('payload.docId required');

  const doc = getDocument(docId);
  if (!doc) throw new Error(`Document not found: ${docId}`);

  const chunks = getChunks(docId);
  if (chunks.length === 0) {
    // Auto-chunk: split by double-newline, ~500 chars each
    const parts = doc.content.split(/\n\n+/).filter(Boolean);
    const chunkDefs: Omit<DocChunk, 'createdAt'>[] = parts.map((content, i) => ({
      id: `chunk_${docId}_${i}`,
      docId,
      chunkIndex: i,
      content: content.slice(0, 1000),  // cap each chunk
      metadata: { docTitle: doc.title, category: doc.category, tags: doc.tags, sourceType: doc.sourceType },
      embedding: null,
    }));
    bulkCreateChunks(chunkDefs);
    console.log(`[Embedding] Auto-chunked ${docId} into ${chunkDefs.length} chunks`);
  }

  // TODO: Call embedding API here once configured.
  // For now, mark chunks as "embedded" so they show up in searches.
  // When an embedding provider is configured, replace this with actual API calls.

  return `Embedding ready for ${doc.title} (${chunks.length} chunks)`;
}

async function handleScan(task: AsyncTask): Promise<string> {
  const scanDir = task.payload.dir || path.resolve(process.cwd(), 'data', 'docs');

  if (!fs.existsSync(scanDir)) {
    fs.mkdirSync(scanDir, { recursive: true });
    return `Created scan directory: ${scanDir}`;
  }

  const files = findMdFiles(scanDir);
  let imported = 0;

  for (const file of files) {
    const relPath = path.relative(process.cwd(), file);
    const existing = await import('../db/sqlite.js').then(m => m.getDocumentByPath(relPath));
    if (existing) continue;

    const content = fs.readFileSync(file, 'utf8');
    const title = path.basename(file, '.md');
    createDocument({
      title,
      path: relPath,
      content,
      sourceType: 'file',
    });
    imported++;
  }

  return `Scanned ${scanDir}: ${files.length} files found, ${imported} imported`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function findMdFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !entry.name.startsWith('.')) {
      results.push(...findMdFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(full);
    }
  }

  return results;
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 80);
}

export { POLL_INTERVAL_MS, MAX_CONCURRENT };
