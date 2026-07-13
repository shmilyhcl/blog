/**
 * URL Watcher — periodically fetches configured URLs, detects content
 * changes via SHA-256 hash comparison, and creates/updates documents.
 *
 * Runs as a background interval loop. Each tick checks which watches
 * are due (based on their intervalSeconds) and triggers fetches.
 * Fetches can be synchronous (inline) or delegated to the task queue.
 */

import { getActiveWatchesDueNow, updateUrlWatch, createDocument, getDocumentByPath, updateDocument } from '../db/sqlite.js';
import { createTask } from '../db/sqlite.js';
import crypto from 'crypto';
import TurndownService from 'turndown';

const td = new TurndownService({ headingStyle: 'atx' });

/** How often to check for due watches (ms). */
const TICK_INTERVAL_MS = 30_000; // every 30 seconds

/** Whether to enqueue as async tasks (true) or fetch inline (false). */
const ENQUEUE_AS_TASKS = true;

let running = false;
let tickCount = 0;
let lastError: string | null = null;

/** Start the URL watcher polling loop. */
export function startUrlWatcher(): void {
  if (running) return;
  running = true;
  tickCount = 0;
  console.log(`[UrlWatcher] Started (tick every ${TICK_INTERVAL_MS / 1000}s, enqueue=${ENQUEUE_AS_TASKS})`);
  tick();
}

/** Stop the URL watcher polling loop. */
export function stopUrlWatcher(): void {
  running = false;
  console.log('[UrlWatcher] Stopped');
}

/** Get watcher runtime status. */
export function getWatcherStatus(): { running: boolean; ticks: number; lastError: string | null } {
  return { running, ticks: tickCount, lastError };
}

async function tick(): Promise<void> {
  if (!running) return;

  try {
    const dueWatches = getActiveWatchesDueNow();
    if (dueWatches.length > 0) {
      console.log(`[UrlWatcher] ${dueWatches.length} watch(es) due, processing...`);
    }

    for (const watch of dueWatches) {
      if (ENQUEUE_AS_TASKS) {
        // Delegate to task queue for async processing
        createTask({
          id: `fetch_${watch.id}_${Date.now()}`,
          type: 'url-fetch',
          payload: {
            url: watch.url,
            category: watch.category,
            tags: watch.tags,
          },
          docId: null,
          maxRetries: 1,
        });
      } else {
        // Inline fetch
        await fetchAndUpdate(watch);
      }

      updateUrlWatch(watch.id, { lastFetchAt: new Date().toISOString() });
    }

    tickCount++;
  } catch (err: any) {
    lastError = err.message;
    console.error('[UrlWatcher] Tick error:', err.message);
  }

  setTimeout(tick, TICK_INTERVAL_MS);
}

async function fetchAndUpdate(watch: { id: string; url: string; lastContentHash: string | null; category?: string | null }): Promise<void> {
  const response = await fetch(watch.url, {
    headers: { 'User-Agent': 'Mozilla/5.0 AssetsBackend/1.0 UrlWatcher' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${watch.url}`);

  const html = await response.text();
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || watch.url;
  const slug = title.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'untitled';
  const markdown = td.turndown(html);
  const contentHash = crypto.createHash('sha256').update(markdown).digest('hex');

  if (watch.lastContentHash === contentHash) {
    console.log(`[UrlWatcher] ${watch.url} unchanged`);
    return;
  }

  console.log(`[UrlWatcher] ${watch.url} changed (hash: ${contentHash.slice(0, 12)}...)`);

  // Create or update the document
  const docPath = `docs/watched/${slug}.md`;
  const existing = getDocumentByPath(docPath);
  if (existing) {
    updateDocument(existing.id, { content: markdown, updatedAt: new Date().toISOString(), wordCount: markdown.trim().split(/\s+/).length });
    console.log(`[UrlWatcher] Updated existing doc: ${title}`);
  } else {
    createDocument({
      id: `doc_${watch.id}_${Date.now()}`,
      title,
      path: docPath,
      category: (watch.category || 'reference') as any,
      content: markdown,
      sourceType: 'url',
      sourceUrl: watch.url,
      status: 'active' as any,
    });
    console.log(`[UrlWatcher] Created new doc: ${title}`);
  }

  // Update the watch with new hash and lastFetchAt
  updateUrlWatch(watch.id, { lastContentHash: contentHash, lastFetchAt: new Date().toISOString() });
}

export { TICK_INTERVAL_MS, ENQUEUE_AS_TASKS };
