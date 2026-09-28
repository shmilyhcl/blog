/**
 * Collector — URL content fetching, file system watching, and auto-ingest.
 */
import fs from 'fs';
import path from 'path';
import { watch, type FSWatcher } from 'chokidar';
import TurndownService from 'turndown';
import { db, createKnowledgeDoc, getKnowledgeDocByPath, updateKnowledgeDoc, getSetting } from '../db/sqlite';
import { chunkDocument } from '../rag/chunker';
import { getEmbeddingsBatch } from '../rag/embedding';
import { storeChunk, deleteChunksForDoc } from '../rag/vectorStore';

const KNOWLEDGE_DIR = path.resolve(process.cwd(), 'assets');
const DOCS_SCAN_DIRS = [
  path.join(KNOWLEDGE_DIR, 'knowledge', 'docs'),
  path.join(KNOWLEDGE_DIR, 'knowledge', 'categories'),
];

let fileWatcher: FSWatcher | null = null;
let watchCallback: ((event: string, filePath: string) => void) | null = null;

/**
 * Fetch URL content and convert to Markdown.
 */
export async function fetchUrl(url: string): Promise<{ title: string; content: string; error?: string }> {
  try {
    // Validate URL
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { title: '', content: '', error: 'Only HTTP/HTTPS URLs are supported' };
    }

    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; KnowledgeBot/1.0)',
      },
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      return { title: '', content: '', error: `HTTP ${response.status}: ${response.statusText}` };
    }

    const html = await response.text();

    // Detect anti-bot probe pages (Cloudflare, Tencent, etc.)
    const isProbePage = /probe\.js|cloudflare|challenge-platform|__cf_chl/i.test(html)
      && !html.includes('read-content')
      && html.replace(/<[^>]+>/g, '').trim().length < 200;

    if (isProbePage) {
      // Fallback: use jina.ai reader which handles JS anti-bot
      return await fetchWithJinaFallback(url);
    }

    // Extract title
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : parsed.hostname + parsed.pathname;

    // Extract main content (try article/main/content tags first, then body)
    let mainContent = html;
    const contentTags = ['article', 'main', '[role="main"]', '.content', '#content', '.post', '.entry'];
    for (const selector of contentTags) {
      const match = html.match(new RegExp(`<${selector}[^>]*>([\\s\\S]*?)</${selector}>`, 'i'));
      if (match && match[1].trim().length > 100) {
        mainContent = match[0];
        break;
      }
    }

    // Convert to Markdown
    const turndown = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
    });

    // Remove scripts, styles, nav, footer
    mainContent = mainContent.replace(/<script[\s\S]*?<\/script>/gi, '');
    mainContent = mainContent.replace(/<style[\s\S]*?<\/style>/gi, '');
    mainContent = mainContent.replace(/<nav[\s\S]*?<\/nav>/gi, '');
    mainContent = mainContent.replace(/<footer[\s\S]*?<\/footer>/gi, '');
    mainContent = mainContent.replace(/<header[\s\S]*?<\/header>/gi, '');

    let markdown = turndown.turndown(mainContent);

    // Clean up
    markdown = markdown
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (markdown.length < 50) {
      return { title, content: '', error: 'Extracted content too short (possibly blocked or JS-rendered page)' };
    }

    return { title, content: markdown };
  } catch (err: any) {
    // Direct fetch failed — try Jina reader as fallback
    console.log(`[collector] Direct fetch failed for ${url}, trying Jina reader fallback`);
    return await fetchWithJinaFallback(url);
  }
}

/**
 * Save fetched URL content as a Markdown file.
 */
export async function saveUrlAsMd(url: string, category?: string, tags?: string[]): Promise<{ docId: string; title: string; path: string; error?: string }> {
  const result = await fetchUrl(url);
  if (result.error) {
    return { docId: '', title: '', path: '', error: result.error };
  }

  // Generate file path
  const slug = result.title
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .substring(0, 80);
  const timestamp = Date.now();
  const fileName = `${slug}_${timestamp}.md`;

  const baseDir = category
    ? path.join(KNOWLEDGE_DIR, 'knowledge', 'categories', category)
    : path.join(KNOWLEDGE_DIR, 'knowledge', 'docs');

  // Ensure directory exists
  fs.mkdirSync(baseDir, { recursive: true });
  const filePath = path.join(baseDir, fileName);
  const relativePath = path.relative(path.join(KNOWLEDGE_DIR, 'knowledge'), filePath);

  // Add source URL as front matter
  const fullContent = `# ${result.title}\n\n> Source: ${url}\n> Fetched: ${new Date().toISOString()}\n\n${result.content}`;

  // Write file
  fs.writeFileSync(filePath, fullContent, 'utf-8');

  // Check if already exists
  const existing = getKnowledgeDocByPath(relativePath);
  let docId: string;

  if (existing) {
    // Update existing
    docId = existing.id;
    updateKnowledgeDoc(docId, { content: fullContent, title: result.title, sourceUrl: url });
  } else {
    // Create new
    docId = `doc_${timestamp}_${Math.random().toString(36).substring(2, 9)}`;
    createKnowledgeDoc({
      id: docId,
      title: result.title,
      path: relativePath,
      category: category || null,
      content: fullContent,
      source: 'url',
      sourceUrl: url,
      tags: tags || [],
      status: 'active',
    });
  }

  return { docId, title: result.title, path: relativePath };
}

/**
 * Ingest a document: chunk, embed, store vectors.
 */
export async function ingestDocument(docId: string): Promise<{ chunks: number; error?: string }> {
  if (!db) return { chunks: 0, error: 'Database not initialized' };

  const doc = db.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(docId) as any;
  if (!doc) return { chunks: 0, error: 'Document not found' };

  try {
    // Chunk the document, then embed all chunks in batched requests
    // (deduplicated via the embedding cache inside getEmbeddingsBatch).
    // Embedding happens BEFORE touching the existing index: it hits the
    // network and can fail or hang, and the old index must stay intact
    // until the new vectors are fully ready.
    const chunks = chunkDocument(doc.content, { chunkSize: 500, overlap: 50 });
    if (chunks.length === 0) {
      return { chunks: 0, error: 'Document produced no chunks' };
    }

    let embeddings: number[][];
    try {
      embeddings = await getEmbeddingsBatch(chunks.map(c => c.content));
    } catch (embedErr: any) {
      return { chunks: 0, error: `Embedding failed (old index preserved): ${embedErr?.message || embedErr}` };
    }

    // Atomic index replacement: delete old + insert new in one transaction,
    // so a crash mid-way can never leave the doc without an index.
    const replaceIndex = db.transaction(() => {
      db.prepare('DELETE FROM doc_chunks WHERE docId = ?').run(docId);
      try { db.prepare('DELETE FROM vec_embeddings WHERE doc_id = ?').run(docId); } catch {}
      try { db.prepare('DELETE FROM vec_chunks WHERE doc_id = ?').run(docId); } catch {}

      let embeddedCount = 0;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        try {
          const chunkId = `chunk_${docId}_${chunk.chunkIndex}`;
          const metadata = {
            docTitle: doc.title,
            category: doc.category || '',
            tags: JSON.parse(doc.tags || '[]'),
            source: doc.source || 'manual',
            docPath: doc.path,
          };

          // Store in doc_chunks
          db.prepare(`
            INSERT INTO doc_chunks (id, docId, chunkIndex, content, metadata, createdAt)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(chunkId, docId, chunk.chunkIndex, chunk.content, JSON.stringify(metadata), new Date().toISOString());

          // Store embedding
          try {
            storeChunk(
              { id: chunkId, docId, chunkIndex: chunk.chunkIndex, content: chunk.content, metadata, createdAt: new Date().toISOString() },
              embeddings[i]
            );
          } catch (vecErr: any) {
            // Fallback: store as JSON
            db.prepare('INSERT OR REPLACE INTO vec_embeddings (chunk_id, doc_id, embedding) VALUES (?, ?, ?)').run(
              chunkId, docId, JSON.stringify(embeddings[i])
            );
          }

          embeddedCount++;
        } catch (err: any) {
          console.warn(`[collector] Failed to store chunk ${chunk.chunkIndex}:`, err.message);
        }
      }

      // Mark doc as embedded
      db.prepare('UPDATE knowledge_docs SET hasEmbedding = 1 WHERE id = ?').run(docId);
      return embeddedCount;
    });

    const embeddedCount = replaceIndex();
    return { chunks: embeddedCount };
  } catch (err: any) {
    return { chunks: 0, error: err.message };
  }
}

/**
 * Start watching directories for new/changed MD files.
 */
export function startFileWatcher(onChange?: (event: string, filePath: string) => void): void {
  if (fileWatcher) {
    fileWatcher.close();
  }

  const dirsToWatch = DOCS_SCAN_DIRS.filter(d => fs.existsSync(d));
  if (dirsToWatch.length === 0) {
    console.log('[collector] No directories to watch');
    return;
  }

  fileWatcher = watch(dirsToWatch, {
    ignored: /(^|[\/\\])\../, // ignore dotfiles
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
  });

  watchCallback = onChange || null;

  fileWatcher
    .on('add', async (filePath) => {
      console.log(`[collector] New file detected: ${filePath}`);
      await handleFileChange('add', filePath);
      onChange?.('add', filePath);
    })
    .on('change', async (filePath) => {
      console.log(`[collector] File changed: ${filePath}`);
      await handleFileChange('change', filePath);
      onChange?.('change', filePath);
    })
    .on('unlink', (filePath) => {
      console.log(`[collector] File removed: ${filePath}`);
      handleFileRemoved(filePath);
      onChange?.('unlink', filePath);
    });

  console.log(`[collector] Watching ${dirsToWatch.length} directories for .md files`);
}

/**
 * Stop the file watcher.
 */
export function stopFileWatcher(): void {
  if (fileWatcher) {
    fileWatcher.close();
    fileWatcher = null;
    console.log('[collector] File watcher stopped');
  }
}

/**
 * Get watcher status.
 */
export function getWatcherStatus(): { isWatching: boolean; watchedPaths: string[] } {
  return {
    isWatching: fileWatcher !== null,
    watchedPaths: fileWatcher ? (fileWatcher as any).getWatched ? Object.keys((fileWatcher as any).getWatched()) : DOCS_SCAN_DIRS.filter(d => fs.existsSync(d)) : [],
  };
}

/**
 * Scan and ingest all MD files in the knowledge directories.
 */
export async function scanAndIngest(): Promise<{ scanned: number; ingested: number; errors: string[] }> {
  const result = { scanned: 0, ingested: 0, errors: [] as string[] };

  for (const dir of DOCS_SCAN_DIRS) {
    if (!fs.existsSync(dir)) continue;

    const files = findMdFiles(dir);
    for (const file of files) {
      result.scanned++;
      const relativePath = path.relative(path.join(KNOWLEDGE_DIR, 'knowledge'), file);

      // Check if already in DB
      const existing = getKnowledgeDocByPath(relativePath);
      if (existing) {
        // Update content
        const content = fs.readFileSync(file, 'utf-8');
        if (content !== existing.content) {
          updateKnowledgeDoc(existing.id, { content });
          const ingestResult = await ingestDocument(existing.id);
          if (ingestResult.error) {
            result.errors.push(`${relativePath}: ${ingestResult.error}`);
          } else {
            result.ingested++;
          }
        }
      } else {
        // Create new
        const content = fs.readFileSync(file, 'utf-8');
        const titleMatch = content.match(/^#\s+(.+)$/m);
        const title = titleMatch ? titleMatch[1].trim() : path.basename(file, '.md');
        const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

        createKnowledgeDoc({
          id: docId,
          title,
          path: relativePath,
          category: extractCategory(relativePath),
          content,
          source: 'file',
          status: 'active',
        });

        const ingestResult = await ingestDocument(docId);
        if (ingestResult.error) {
          result.errors.push(`${relativePath}: ${ingestResult.error}`);
        } else {
          result.ingested++;
        }
      }
    }
  }

  return result;
}

/**
 * Generate a summary for a document using LLM.
 */
export async function generateSummary(docId: string): Promise<{ summary: string; error?: string }> {
  if (!db) return { summary: '', error: 'Database not initialized' };

  const doc = db.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(docId) as any;
  if (!doc) return { summary: '', error: 'Document not found' };

  try {
    const { callUnifiedLlm } = await import('../llm');
    const content = doc.content.length > 4000 ? doc.content.substring(0, 4000) + '\n...(truncated)' : doc.content;

    const result = await callUnifiedLlm({
      prompt: `请为以下文档生成一段简洁的摘要（100-200字），概括主要内容：\n\n${content}`,
      systemInstruction: '你是一个专业的文档摘要助手。请用中文生成简洁的摘要。',
      schema: {
        type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'],
      },
      model: getSetting('chatModel', getSetting('selectedModel', 'gpt-4o-mini')),
    });

    let parsed: { summary: string };
    try { parsed = JSON.parse(result); } catch { parsed = { summary: result }; }

    // Save summary
    db.prepare('UPDATE knowledge_docs SET summary = ? WHERE id = ?').run(parsed.summary || result, docId);

    return { summary: parsed.summary || result };
  } catch (err: any) {
    return { summary: '', error: err.message };
  }
}

// ─── Internal Helpers ───────────────────────────────────────────────────────

/**
 * Fetch URL via jina.ai reader — handles JS-rendered and anti-bot pages.
 */
async function fetchWithJinaFallback(url: string): Promise<{ title: string; content: string; error?: string }> {
  try {
    const jinaRes = await fetch(`https://r.jina.ai/${url}`, {
      headers: { 'Accept': 'text/plain', 'X-Timeout': '15' },
      signal: AbortSignal.timeout(30000),
    });
    if (!jinaRes.ok) {
      return { title: '', content: '', error: `Jina reader failed: ${jinaRes.status}` };
    }
    let rawContent = await jinaRes.text();
    // Strip jina's metadata headers (Title/URL/Published/Markdown Content:)
    let cleanContent = rawContent.replace(/^(?:Title|URL Source|Published Time|Markdown Content|Content):[^\n]*\n?/gm, '').trim();
    // Remove trailing numeric artifacts (common from Chinese novel sites)
    cleanContent = cleanContent.replace(/\s*\d+\n/g, '\n').trim();
    // Extract title from jina's Title header
    const titleMatch = rawContent.match(/^Title:\s*(.+)$/m);
    const title = titleMatch ? titleMatch[1].trim() : new URL(url).hostname;
    if (cleanContent.length < 50) {
      return { title, content: '', error: 'Extracted content too short via Jina reader' };
    }
    return { title, content: cleanContent.slice(0, 100000) };
  } catch (err: any) {
    return { title: '', content: '', error: `Jina reader error: ${err.message}` };
  }
}

async function handleFileChange(event: string, filePath: string): Promise<void> {
  if (!filePath.endsWith('.md')) return;

  const relativePath = path.relative(path.join(KNOWLEDGE_DIR, 'knowledge'), filePath);
  const content = fs.readFileSync(filePath, 'utf-8');
  const titleMatch = content.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : path.basename(filePath, '.md');

  const existing = getKnowledgeDocByPath(relativePath);
  if (existing) {
    updateKnowledgeDoc(existing.id, { content, title });
    // Re-ingest
    ingestDocument(existing.id).catch(e => console.warn('[collector] Auto-ingest failed:', e));
  } else {
    const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    createKnowledgeDoc({
      id: docId,
      title,
      path: relativePath,
      category: extractCategory(relativePath),
      content,
      source: 'file',
      status: 'active',
    });
    ingestDocument(docId).catch(e => console.warn('[collector] Auto-ingest failed:', e));
  }
}

function handleFileRemoved(filePath: string): void {
  const relativePath = path.relative(path.join(KNOWLEDGE_DIR, 'knowledge'), filePath);
  const doc = getKnowledgeDocByPath(relativePath);
  if (doc) {
    // Full cleanup across all three tables (chunks + vectors + doc).
    deleteChunksForDoc(doc.id);
    if (db) {
      db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(doc.id);
    }
  }
}

function findMdFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findMdFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractCategory(relativePath: string): string | null {
  const parts = relativePath.split(path.sep);
  if (parts.length > 1 && parts[0] === 'categories') {
    return parts.slice(1, -1).join('/');
  }
  return null;
}
