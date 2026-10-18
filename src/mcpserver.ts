/**
 * Model Context Protocol (MCP) Server
 * Exports MCP schemas, lists available tools, and executes calls securely.
 * Supports real web fetching (Dev.to, Hacker News, GitHub Trending) and real shell execution.
 */

import { McpTool, CollectedItem } from './types';
import { addCollectedItem } from './db/sqlite';
import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { evaluateToolSafety } from './safetyRules';

// ---------------------------------------------------------------------------
// In-memory cache with TTL (5 minutes default)
// ---------------------------------------------------------------------------

interface CacheEntry<T> {
  data: T;
  expiresAt: number; // ms timestamp
}

const cache = new Map<string, CacheEntry<any>>();

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (entry && entry.expiresAt > Date.now()) {
    return entry.data as T;
  }
  if (entry) cache.delete(key); // expired
  return null;
}

function setCached<T>(key: string, data: T, ttlMs: number = 5 * 60 * 1000): void {
  cache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

// ---------------------------------------------------------------------------
// Retry wrapper for fetch functions
// ---------------------------------------------------------------------------

async function withRetry<T>(fetchFn: () => Promise<T>, maxRetries: number = 2, label: string = 'fetch'): Promise<T> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fetchFn();
      if (attempt > 0) console.log(`[MCP] ${label} succeeded on retry ${attempt}`);
      return result;
    } catch (error: any) {
      lastError = error;
      console.log(`[MCP] ${label} attempt ${attempt + 1} failed: ${error.message}`);
      if (attempt < maxRetries) {
        const delayMs = 1000 * Math.pow(2, attempt);
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  }
  throw lastError || new Error(`${label} failed after ${maxRetries + 1} attempts`);
}

// ---------------------------------------------------------------------------
// Tool Schemas (unchanged — agent decisions depend on these)
// ---------------------------------------------------------------------------

export const mcpToolsList: McpTool[] = [
  {
    name: 'fetch_webpage',
    description: 'Fetch news feed or webpage articles. Use `category` for topic search (Dev.to, Hacker News, GitHub Trending), or `url` to fetch a specific article page.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Subject of study (e.g. LLM, AI, coding, agents, tech-news, github-trending)' },
        url: { type: 'string', description: 'Direct URL to fetch a specific article page (e.g. https://dev.to/author/slug-123)' },
        count: { type: 'number', description: 'Number of articles/headlines to retrieve' }
      },
      required: []
    }
  },
  {
    name: 'web_search',
    description: 'General web search (DuckDuckGo). Use for researching arbitrary topics beyond tech news — returns titles, URLs, and snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (natural language, any language)' },
        count: { type: 'number', description: 'Number of results to retrieve (default 6, max 10)' }
      },
      required: ['query']
    }
  },
  {
    name: 'write_file',
    description: 'Create or overwrite files in the project directory.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'File path, relative to the working directory (or absolute inside it). Paths escaping the working directory are rejected.' },
        content: { type: 'string', description: 'Text contents to write' }
      },
      required: ['filename', 'content']
    }
  },
  {
    name: 'replace_file_content',
    description: 'Replace a specific block of text in an existing file with new content. Safer and more token-efficient than write_file for edits.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'File path, relative to the working directory (or absolute inside it). Paths escaping the working directory are rejected.' },
        targetContent: { type: 'string', description: 'Exact text snippet to find and replace in the file.' },
        replacementContent: { type: 'string', description: 'New text snippet to insert in place of targetContent.' }
      },
      required: ['filename', 'targetContent', 'replacementContent']
    }
  },
  {
    name: 'read_file',
    description: 'Read a text file inside the working directory (sandboxed). Sensitive files (.env, private keys) are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'File path, relative to the working directory (or absolute inside it). Paths escaping the working directory are rejected.' }
      },
      required: ['filename']
    }
  },
  {
    name: 'list_directory',
    description: 'List the entries of a directory inside the working directory (sandboxed).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path, relative to the working directory (default "."). Paths escaping the working directory are rejected.' }
      },
      required: []
    }
  },
  {
    name: 'execute_bash_command',
    description: 'Execute shell commands inside the sandboxed target environment (e.g., npm install, npx build, ls, git status).',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell instruction to run' }
      },
      required: ['command']
    }
  }
];

// ---------------------------------------------------------------------------
// Fallback mock data — only used when ALL real sources are unreachable
// ---------------------------------------------------------------------------

const fallbackNewsDatabase = [
  { title: "AI coding agents become mainstream in 2026", source: "TechCrunch", content: "Developer adoption of AI coding agents has crossed 60% in enterprise teams.", url: "https://techcrunch.com", date: "2026-06-23" },
  { title: "Claude Code changes terminal developer productivity", source: "Dev.to", content: "Anthropic's Claude Code tool executes automated edits, testing loops, and code migrations natively in terminals.", url: "https://dev.to", date: "2026-06-22" },
  { title: "Hacker News discusses open-source AI models", source: "HackerNews", content: "Community debate around open-weight vs closed-source models continues.", url: "https://news.ycombinator.com", date: "2026-06-21" },
  { title: "MCP Server ecosystem sees exponential growth", source: "GitHub Blog", content: "Thousands of new MCP servers published on npm for AI agent integrations.", url: "https://github.blog", date: "2026-06-20" },
  { title: "Agentic Workflows replace traditional copilot prompts", source: "Wired", content: "Shift from static copilot inputs to autonomous tool-using agents backed by MCP.", url: "https://wired.com", date: "2026-06-19" }
];

// ---------------------------------------------------------------------------
// Data Source: Dev.to API
// ---------------------------------------------------------------------------

interface DevToArticle {
  title: string;
  description: string;
  url: string;
  published_at: string;
  user: { name: string };
  tags: string[];
}

async function fetchDevToArticles(category: string, count: number): Promise<CollectedItem[]> {
  // Check cache first
  const cacheKey = `devto:${category}:${count}`;
  const cached = getCached<CollectedItem[]>(cacheKey);
  if (cached) {
    console.log(`[MCP] Dev.to returned from cache for category="${category}"`);
    return cached;
  }

  const tags = category === 'ai' ? 'ai' : category === 'llm' ? 'llm' : category === 'agents' ? 'ai' : category;
  const apiUrl = `https://dev.to/api/articles?tag=${encodeURIComponent(tags)}&sort_by=published_at&sort_direction=desc&page=1&per_page=${Math.min(count, 30)}`;

  console.log(`[MCP] Fetching Dev.to articles: ${apiUrl}`);

  // Retry at THIS level: the fetch closure must throw on failure for
  // withRetry to see it (the old inner try/catch swallowed errors and
  // returned [], so retries never fired).
  let result: CollectedItem[] = [];
  try {
    result = await withRetry(async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(apiUrl, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`Dev.to API returned ${res.status}`);
        }
        const articles = (await res.json()) as DevToArticle[];
        return articles.slice(0, count).map((a, i) => ({
          id: `devto-${Date.now()}-${i}`,
          source: 'Dev.to',
          title: a.title,
          content: a.description || '',
          timestamp: a.published_at || new Date().toISOString(),
          url: a.url,
          author: a.user?.name || 'anonymous',
          tags: Array.isArray(a.tags) ? a.tags.join(', ') : (typeof a.tags === 'string' ? a.tags : '')
        }));
      } finally {
        clearTimeout(timeoutId);
      }
    }, 2, 'Dev.to');
  } catch (error: any) {
    console.error(`[MCP] Dev.to fetch failed after retries: ${error.message}`);
    return [];
  }

  // Cache success only — caching an empty result would pin a transient
  // outage for the whole TTL.
  if (result.length > 0) {
    setCached(cacheKey, result, 5 * 60 * 1000);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Data Source: Hacker News API
// ---------------------------------------------------------------------------

interface HNItem {
  id: number;
  title?: string;
  url?: string;
  score?: number;
  by?: string;
  time?: number;
  descendants?: number;
  type?: string;
}

async function fetchHackerNewsStories(count: number): Promise<CollectedItem[]> {
  console.log('[MCP] Fetching Hacker News top stories...');

  try {
    // Step 1: Get top story IDs
    const topIdsRes = await fetch('https://hacker-news.firebaseio.com/v0/topstories.json', { signal: AbortSignal.timeout(10_000) });
    const topIds: number[] = await topIdsRes.json();
    const idsToFetch = topIds.slice(0, Math.min(count * 3, 60)); // fetch more to filter for AI relevance

    // Step 2: Fetch individual items in parallel (limit concurrency)
    const items: HNItem[] = [];
    const batchSize = 10;
    for (let i = 0; i < idsToFetch.length; i += batchSize) {
      const batch = idsToFetch.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map(id =>
          fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json())
        )
      );
      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) {
          items.push(result.value);
        }
      }
    }

    // Filter for AI/tech relevance and map to CollectedItem
    const aiKeywords = ['ai', 'llm', 'gpt', 'claude', 'openai', 'anthropic', 'gemini', 'machine learning', 'agent', 'model', 'llama', 'deepseek'];
    let relevant = items
      .filter(item => item.title && item.type === 'story')
      .filter(item => aiKeywords.some(kw => item.title!.toLowerCase().includes(kw) || (item.url && item.url.toLowerCase().includes(kw))))
      .slice(0, count);

    // Fallback: if no AI stories found, return top stories by score regardless of topic
    if (relevant.length === 0) {
      console.log('[MCP] HN: no AI-related stories found, falling back to top stories by score');
      relevant = items
        .filter(item => item.title && item.type === 'story')
        .sort((a, b) => (b.score || 0) - (a.score || 0))
        .slice(0, count);
    }

    return relevant.map((item, i) => ({
      id: `hn-${item.id || i}-${Date.now()}`,
      source: 'Hacker News',
      title: item.title || 'Untitled',
      content: item.url ? `URL: ${item.url}${item.score ? ` (score: ${item.score})` : ''}` : '',
      timestamp: item.time ? new Date(item.time * 1000).toISOString() : new Date().toISOString(),
      url: item.url || `https://news.ycombinator.com/item?id=${item.id}`,
      author: item.by || 'anonymous',
      score: item.score || 0
    }));
  } catch (error: any) {
    console.error(`[MCP] Hacker News fetch failed: ${error.message}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Data Source: GitHub Trending
// ---------------------------------------------------------------------------

async function fetchGitHubTrending(count: number): Promise<CollectedItem[]> {
  console.log('[MCP] Fetching GitHub Trending repos...');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch('https://github.com/trending?since=daily', {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      redirect: 'follow'
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error(`GitHub Trending returned ${res.status}`);
    }

    const html = await res.text();
    const items: CollectedItem[] = [];

    // Simple regex-based extraction of trending repos
    // Matches: <h2 class="h3 lh-condensed">...<a href="/owner/repo">...</a>...</h2>
    const repoRegex = /<article[^>]*>.*?<h2[^>]*>.*?<a\s+href="([^"]+)".*?<\/a>.*?<\/h2>.*?<p[^>]*>([\s\S]*?)<\/p>.*?<\/article>/gi;
    let match;
    let idx = 0;
    while ((match = repoRegex.exec(html)) !== null && idx < count) {
      const repoPath = match[1].trim();
      const description = match[2].replace(/<[^>]*>/g, '').replace(/\n/g, ' ').trim();
      const repoName = repoPath.replace(/^\//, '');

      items.push({
        id: `gh-trending-${idx}`,
        source: 'GitHub Trending',
        title: repoName,
        content: description || 'No description',
        timestamp: new Date().toISOString(),
        url: `https://github.com${repoPath}`,
        author: '',
        tags: 'trending'
      });
      idx++;
    }

    return items.slice(0, count);
  } catch (error: any) {
    clearTimeout(timeoutId);
    const errMsg = error.message || 'Unknown error';
    console.error(`[MCP] GitHub Trending fetch failed: ${errMsg}`);
    // Return [] — the caller's "(No results found)" branch informs the agent
    // without persisting an error pseudo-item into collected_items.
    return [];
  }
}

// ---------------------------------------------------------------------------
// URL fetcher — fetch a single article page by direct URL
// ---------------------------------------------------------------------------

async function fetchArticleByUrl(url: string): Promise<CollectedItem[]> {
  console.log(`[MCP] Fetching article from URL: ${url}`);

  // Check cache first
  const cacheKey = `url:${url}`;
  const cached = getCached<CollectedItem[]>(cacheKey);
  if (cached) {
    console.log('[MCP] URL fetch returned from cache');
    return cached;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MCP-Agent/1.0)' }
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }

    const html = await res.text();

    // Extract title, content from HTML
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s*\|.*$/, '').trim() : url;

    // Try to extract meta description
    const descMatch = html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i)
                   || html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']description["']/i);
    const description = descMatch ? descMatch[1] : '';

    // Extract article body (first meaningful paragraph blocks)
    const bodyMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
    const articleBody = bodyMatch
      ? bodyMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000)
      : '';

    const item: CollectedItem = {
      id: `url-${Date.now()}`,
      source: new URL(url).hostname,
      title,
      content: description || articleBody.slice(0, 300),
      timestamp: new Date().toISOString(),
      url,
      author: '',
      tags: ''
    };

    const result = [item];
    setCached(cacheKey, result, 10 * 60 * 1000); // Cache URL fetches for 10 minutes
    return result;
  } catch (error: any) {
    clearTimeout(timeoutId);
    console.error(`[MCP] URL fetch failed: ${error.message}`);
    return [{
      id: `url-error-${Date.now()}`,
      source: 'URL Fetch Error',
      title: `Failed to fetch: ${url}`,
      content: error.message,
      timestamp: new Date().toISOString(),
      url,
      author: '',
      tags: ''
    }];
  }
}

// ---------------------------------------------------------------------------
// Data Source: DuckDuckGo general web search
// ---------------------------------------------------------------------------

function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

/** DuckDuckGo wraps result links in a /l/?uddg=<encoded-url> redirect — unwrap it. */
function decodeDdgHref(href: string): string {
  try {
    const absolute = href.startsWith('//') ? `https:${href}` : href;
    const uddg = new URL(absolute).searchParams.get('uddg');
    return uddg || absolute;
  } catch {
    return href;
  }
}

async function searchDuckDuckGo(query: string, count: number): Promise<CollectedItem[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html',
        'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8'
      }
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error(`DuckDuckGo returned ${res.status}`);
    }

    const html = await res.text();

    const titleRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippetRegex = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;

    const titles: Array<{ url: string; title: string }> = [];
    let match: RegExpExecArray | null;
    while ((match = titleRegex.exec(html)) !== null && titles.length < count) {
      titles.push({ url: decodeDdgHref(match[1]), title: stripHtmlTags(match[2]) });
    }

    const snippets: string[] = [];
    while ((match = snippetRegex.exec(html)) !== null && snippets.length < titles.length + count) {
      snippets.push(stripHtmlTags(match[1]));
    }

    const items: CollectedItem[] = titles.map((t, i) => ({
      id: `web-${i}-${Date.now()}`,
      source: 'DuckDuckGo',
      title: t.title,
      content: snippets[i] || '',
      timestamp: new Date().toISOString(),
      url: t.url,
      author: '',
      tags: 'web-search'
    }));

    console.log(`[MCP] web_search(DuckDuckGo) "${query.slice(0, 60)}" returned ${items.length} results`);
    return items;
  } catch (error: any) {
    clearTimeout(timeoutId);
    console.error(`[MCP] DuckDuckGo search failed: ${error.message}`);
    return [];
  }
}

async function searchBing(query: string, count: number): Promise<CollectedItem[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&count=${Math.max(count, 10)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html',
        'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8'
      }
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error(`Bing returned ${res.status}`);
    }

    const html = await res.text();

    const itemRegex = /<li class="b_algo"[\s\S]*?<h2[^>]*><a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/gi;
    const items: CollectedItem[] = [];
    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(html)) !== null && items.length < count) {
      items.push({
        id: `bing-${items.length}-${Date.now()}`,
        source: 'Bing',
        title: stripHtmlTags(match[2]),
        content: stripHtmlTags(match[3]),
        timestamp: new Date().toISOString(),
        url: match[1],
        author: '',
        tags: 'web-search'
      });
    }

    console.log(`[MCP] web_search(Bing) "${query.slice(0, 60)}" returned ${items.length} results`);
    return items;
  } catch (error: any) {
    clearTimeout(timeoutId);
    console.error(`[MCP] Bing search failed: ${error.message}`);
    return [];
  }
}

/** Try search engines in order; return the first that yields results. */
async function searchWeb(query: string, count: number): Promise<CollectedItem[]> {
  for (const engine of [searchDuckDuckGo, searchBing]) {
    const items = await engine(query, count);
    if (items.length > 0) return items;
  }
  return [{
    id: `web-error-${Date.now()}`,
    source: 'Web Search',
    title: 'Web search unavailable',
    content: `Could not search the web for "${query}" (all search engines unreachable from this host). Try rephrasing the query or rely on other sources.`,
    timestamp: new Date().toISOString(),
    url: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
    author: '',
    tags: ''
  }];
}

// ---------------------------------------------------------------------------
// Multi-source aggregator (default fallback for unknown categories)
// ---------------------------------------------------------------------------

async function fetchMultiSource(category: string, count: number): Promise<CollectedItem[]> {
  console.log(`[MCP] Multi-source fetch for category: ${category}`);

  const [devto, hn] = await Promise.allSettled([
    fetchDevToArticles(category, Math.ceil(count / 2)),
    fetchHackerNewsStories(Math.ceil(count / 2))
  ]);

  const results: CollectedItem[] = [];
  if (devto.status === 'fulfilled') results.push(...devto.value);
  if (hn.status === 'fulfilled') results.push(...hn.value);

  // If both sources failed, use fallback mocks
  if (results.length === 0) {
    console.log('[MCP] All real sources failed, using fallback mock data');
    const cat = category.toLowerCase();
    return fallbackNewsDatabase
      .filter(item => item.title.toLowerCase().includes(cat) || item.content.toLowerCase().includes(cat))
      .slice(0, count)
      .map((item, i) => ({
        id: `fallback-${i}`,
        source: item.source,
        title: item.title,
        content: item.content,
        timestamp: new Date().toISOString(),
        url: item.url,
        author: '',
        tags: ''
      }));
  }

  return results.slice(0, count);
}

// ---------------------------------------------------------------------------
// Route category → data source
// ---------------------------------------------------------------------------

function resolveDataSource(category: string): { name: string; fetchFn: () => Promise<CollectedItem[]> } {
  const cat = category.toLowerCase();

  if (cat === 'github' || cat === 'trending' || cat === 'github-trending') {
    return { name: 'GitHub Trending', fetchFn: () => fetchGitHubTrending(15) };
  }

  if (cat === 'tech-news' || cat === 'hackernews' || cat === 'hn') {
    return { name: 'Hacker News', fetchFn: () => fetchHackerNewsStories(20) };
  }

  if (cat === 'ai' || cat === 'llm' || cat === 'agents' || cat === 'coding' || cat === 'ml' || cat === 'machinelearning') {
    return { name: 'Dev.to', fetchFn: () => fetchDevToArticles(cat, 20) };
  }

  // Default: multi-source aggregator
  return { name: 'Multi-source', fetchFn: () => fetchMultiSource(cat, 20) };
}

// ---------------------------------------------------------------------------
// Path containment for sandboxed file writes
// ---------------------------------------------------------------------------

/**
 * Realpath `p`, tolerating non-existent trailing segments: walks up to the
 * nearest existing ancestor, resolves it, and rejoins the unresolved tail.
 * Returns null only if even the filesystem root cannot be stat'd.
 */
function realpathBestEffort(p: string): string | null {
  let probe = path.resolve(p);
  let tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(probe), ...tail);
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return null;
      tail.unshift(path.basename(probe));
      probe = parent;
    }
  }
}

/**
 * Resolve `target` for a filesystem operation inside `baseDir`, refusing
 * escapes. Checks lexical containment first, then re-checks after symlink
 * resolution (macOS /tmp → /private/tmp, or a symlinked dir planted inside
 * the sandbox). `allowSelf` permits target === baseDir (needed for listing
 * the sandbox root itself). Returns the resolved real path, or null when
 * the target is outside baseDir.
 */
function resolveContainedPath(baseDir: string, target: string, allowSelf: boolean = false): string | null {
  const lexical = path.relative(baseDir, target);
  if (lexical === '') {
    return allowSelf ? realpathBestEffort(baseDir) : null;
  }
  if (lexical.startsWith('..') || path.isAbsolute(lexical)) return null;
  const realBase = realpathBestEffort(baseDir);
  const realTarget = realpathBestEffort(target);
  if (!realBase || !realTarget) return null;
  const real = path.relative(realBase, realTarget);
  if (real === '') {
    return allowSelf ? realTarget : null;
  }
  if (real.startsWith('..') || path.isAbsolute(real)) return null;
  return realTarget;
}

// ---------------------------------------------------------------------------
// Main MCP Executor
// ---------------------------------------------------------------------------

export async function executeMcpCall(toolName: string, args: any, workingDir?: string): Promise<{ success: boolean; result: string; tokensConsumed: number }> {
  let resultStr = '';
  let tokens = 100;

  // Resolve workingDir: use provided dir or fall back to project root
  const baseDir = workingDir ? path.resolve(process.cwd(), workingDir) : process.cwd();

  try {
    switch (toolName) {
      case 'fetch_webpage': {
        const count = args.count || 5;

        // Priority 1: Direct URL fetch
        if (args.url && typeof args.url === 'string' && args.url.startsWith('http')) {
          console.log(`[MCP] fetch_webpage: url="${args.url}"`);
          const items = await fetchArticleByUrl(args.url);
          resultStr = JSON.stringify(items.map(item => ({
            title: item.title,
            source: item.source,
            content: item.content,
            url: item.url,
            date: item.timestamp
          })), null, 2);
          tokens += resultStr.length / 4;
          break;
        }

        // Priority 2: Category-based search
        const cat = String(args.category || 'AI');

        // Route to the appropriate data source
        const source = resolveDataSource(cat);
        console.log(`[MCP] fetch_webpage: category="${cat}", count=${count}, source=${source.name}`);

        const items = await source.fetchFn();

        if (items.length === 0) {
          // Last resort fallback
          resultStr = JSON.stringify([
            { title: '(No results found)', source: 'N/A', content: `The category "${cat}" returned no articles from ${source.name}. Try a different category.`, url: '', date: new Date().toISOString() }
          ], null, 2);
        } else {
          // Save to database
          for (const item of items.slice(0, count)) {
            addCollectedItem({
              id: item.id,
              source: item.source,
              title: item.title,
              content: item.content,
              timestamp: item.timestamp
            });
          }

          resultStr = JSON.stringify(items.slice(0, count).map(item => ({
            title: item.title,
            source: item.source,
            content: item.content,
            url: (item as any).url || '',
            author: (item as any).author || '',
            date: item.timestamp
          })), null, 2);
        }

        tokens += resultStr.length / 4;
        console.log(`[MCP] fetch_webpage returned ${items.length} items from ${source.name}`);
        break;
      }

      case 'web_search': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          resultStr = 'Error: web_search requires a non-empty query string.';
          tokens += 40;
          break;
        }
        const count = Math.min(Number(args.count) || 6, 10);

        const cacheKey = `websearch:${query}:${count}`;
        const cached = getCached<CollectedItem[]>(cacheKey);
        const items = cached || await searchWeb(query, count);
        if (!cached) setCached(cacheKey, items, 10 * 60 * 1000);

        resultStr = JSON.stringify(items.slice(0, count).map(item => ({
          title: item.title,
          source: item.source,
          content: item.content,
          url: item.url
        })), null, 2);
        tokens += resultStr.length / 4;
        break;
      }

      case 'write_file': {
        if (!args.filename || typeof args.filename !== 'string') {
          resultStr = `Error: write_file requires a valid filename. Received: ${JSON.stringify(args.filename)}.`;
          tokens += 40;
          break;
        }
        if (!args.content || typeof args.content !== 'string') {
          resultStr = `Error: write_file requires non-empty content. Received: ${JSON.stringify(args.content).slice(0, 100)}.`;
          tokens += 40;
          break;
        }

        // Rule gate first: dangerous targets (sensitive dotfiles, system dirs) are rejected deterministically.
        const safetyVerdict = evaluateToolSafety(toolName, args, workingDir);
        if (safetyVerdict.decision === 'block') {
          resultStr = `SAFETY BLOCK: ${safetyVerdict.reason}\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        // Resolve the target path: absolute paths are honored when they land
        // inside the working directory; relative paths are resolved against it.
        const requested = path.isAbsolute(args.filename)
          ? path.resolve(args.filename)
          : path.resolve(baseDir, args.filename);

        // Hard containment guarantee (lexical + symlink-resolved), independent
        // of any safety verdict — writes must stay inside baseDir.
        const target = resolveContainedPath(baseDir, requested);
        if (!target) {
          resultStr = `SAFETY BLOCK: Refusing to write '${requested}' — outside working directory '${baseDir}'.\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        // Ensure parent directory exists
        if (!fs.existsSync(path.dirname(target))) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
        }

        fs.writeFileSync(target, args.content, 'utf8');
        resultStr = `Successfully wrote ${args.content.length} characters to file '${target}'.`;
        tokens += 80;
        break;
      }

      case 'replace_file_content': {
        if (!args.filename || typeof args.filename !== 'string') {
          resultStr = `Error: replace_file_content requires a valid filename. Received: ${JSON.stringify(args.filename)}.`;
          tokens += 40;
          break;
        }
        if (typeof args.targetContent !== 'string' || typeof args.replacementContent !== 'string') {
          resultStr = `Error: replace_file_content requires targetContent and replacementContent strings.`;
          tokens += 40;
          break;
        }

        const safetyVerdict = evaluateToolSafety(toolName, args, workingDir);
        if (safetyVerdict.decision === 'block') {
          resultStr = `SAFETY BLOCK: ${safetyVerdict.reason}\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        const requested = path.isAbsolute(args.filename)
          ? path.resolve(args.filename)
          : path.resolve(baseDir, args.filename);

        const target = resolveContainedPath(baseDir, requested);
        if (!target) {
          resultStr = `SAFETY BLOCK: Refusing to edit '${requested}' — outside working directory '${baseDir}'.\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        if (!fs.existsSync(target)) {
          resultStr = `Error: File '${requested}' does not exist. Use write_file to create new files.`;
          tokens += 40;
          break;
        }

        const original = fs.readFileSync(target, 'utf8');
        const occurrences = original.split(args.targetContent).length - 1;

        if (occurrences === 0) {
          resultStr = `Error: targetContent was not found in '${args.filename}'. Make sure the whitespace and text match exactly.`;
          tokens += 50;
          break;
        }

        if (occurrences > 1) {
          resultStr = `Error: targetContent was found ${occurrences} times in '${args.filename}'. Provide more surrounding context to uniquely identify the block to replace.`;
          tokens += 50;
          break;
        }

        const updated = original.replace(args.targetContent, args.replacementContent);
        fs.writeFileSync(target, updated, 'utf8');
        resultStr = `Successfully replaced content in '${args.filename}'.`;
        tokens += 70;
        break;
      }

      case 'read_file': {
        if (!args.filename || typeof args.filename !== 'string') {
          resultStr = `Error: read_file requires a valid filename. Received: ${JSON.stringify(args.filename)}.`;
          tokens += 40;
          break;
        }

        // Refuse credential/key files regardless of location
        const base = path.basename(args.filename);
        const sensitive =
          base.startsWith('.env') ||
          /\.(pem|key)$/i.test(base) ||
          /^(id_rsa|id_ed25519|id_ecdsa)/.test(base) ||
          /(^|\/)\.(ssh|aws|gnupg)(\/|$)/.test(args.filename);
        if (sensitive) {
          resultStr = `SAFETY BLOCK: Refusing to read '${args.filename}' — sensitive file (credentials/keys).\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        const requested = path.isAbsolute(args.filename)
          ? path.resolve(args.filename)
          : path.resolve(baseDir, args.filename);
        const target = resolveContainedPath(baseDir, requested);
        if (!target) {
          resultStr = `SAFETY BLOCK: Refusing to read '${requested}' — outside working directory '${baseDir}'.\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          resultStr = `Error: '${target}' does not exist or is not a regular file.`;
          tokens += 40;
          break;
        }

        const stat = fs.statSync(target);
        const MAX_READ_BYTES = 256 * 1024;
        const size = Math.min(stat.size, MAX_READ_BYTES);
        const buf = Buffer.alloc(size);
        const fd = fs.openSync(target, 'r');
        try {
          fs.readSync(fd, buf, 0, size, 0);
        } finally {
          fs.closeSync(fd);
        }
        const truncated = stat.size > MAX_READ_BYTES;
        resultStr = buf.toString('utf8')
          + (truncated ? `\n\n[... truncated: showing first ${MAX_READ_BYTES} of ${stat.size} bytes]` : '');
        tokens += resultStr.length / 4;
        break;
      }

      case 'list_directory': {
        const dirArg = typeof args.path === 'string' && args.path ? args.path : '.';
        const requestedDir = path.isAbsolute(dirArg)
          ? path.resolve(dirArg)
          : path.resolve(baseDir, dirArg);
        const targetDir = resolveContainedPath(baseDir, requestedDir, true);
        if (!targetDir) {
          resultStr = `SAFETY BLOCK: Refusing to list '${requestedDir}' — outside working directory '${baseDir}'.\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
          resultStr = `Error: '${targetDir}' does not exist or is not a directory.`;
          tokens += 40;
          break;
        }

        const MAX_ENTRIES = 200;
        const entries = fs.readdirSync(targetDir, { withFileTypes: true });
        const lines: string[] = [];
        for (const entry of entries.slice(0, MAX_ENTRIES)) {
          if (entry.isDirectory()) {
            lines.push(`${entry.name}/`);
          } else if (entry.isFile()) {
            try {
              const s = fs.statSync(path.join(targetDir, entry.name));
              lines.push(`${entry.name} (${s.size} bytes)`);
            } catch {
              lines.push(entry.name);
            }
          } else if (entry.isSymbolicLink()) {
            lines.push(`${entry.name} -> (symlink)`);
          } else {
            lines.push(entry.name);
          }
        }
        if (entries.length > MAX_ENTRIES) {
          lines.push(`[... ${entries.length - MAX_ENTRIES} more entries omitted]`);
        }
        resultStr = lines.length > 0 ? lines.join('\n') : '(empty directory)';
        tokens += resultStr.length / 4 + 20;
        break;
      }

      case 'execute_bash_command': {
        const cmd = String(args.command || '');
        if (!cmd) {
          resultStr = 'Error: execute_bash_command requires a non-empty command string.';
          tokens += 40;
          break;
        }
        const cwdDisplay = workingDir || '(project root)';

        // Pre-execution safety check using the existing rules
        const safetyVerdict = evaluateToolSafety(toolName, args, workingDir);
        if (safetyVerdict.decision === 'block') {
          resultStr = `stderr: SAFETY BLOCK: ${safetyVerdict.reason}\ncode: 1 (REJECTED)`;
          tokens += 60;
          break;
        }

        // Execute the real command. The shell runs detached (own process
        // group) so grandchildren (npm test → node …) can be reaped after
        // the shell dies; env is filtered so API keys/secrets are never
        // visible to sandboxed commands.
        console.log(`[MCP] execute_bash_command: "${cmd}" (cwd: ${cwdDisplay})`);
        const sandboxEnv: NodeJS.ProcessEnv = { FORCE_COLOR: '0' };
        for (const [k, v] of Object.entries(process.env)) {
          if (v === undefined) continue;
          if (/API_KEY|APIKEY|_TOKEN|_SECRET|_PASSWORD|PRIVATE_KEY/i.test(k)) continue;
          sandboxEnv[k] = v;
        }

        const execResult = await new Promise<{ stdout: string; stderr: string; code: number | null; signal?: string | null }>((resolve) => {
          // Declared before exec: a synchronous callback must not hit a TDZ.
          let childProc: ReturnType<typeof exec> | undefined;
          childProc = exec(cmd, {
            cwd: workingDir || process.cwd(),
            timeout: 30000,
            killSignal: 'SIGTERM',
            maxBuffer: 1024 * 1024, // 1MB buffer
            encoding: 'utf8',
            env: sandboxEnv,
            // Not in @types/node ExecOptions but honored at runtime — gives
            // the shell its own process group so grandchildren can be reaped.
            detached: true
          } as any, (error: Error | null, stdout: string, stderr: string) => {
            // exec semantics: success → error is null; non-zero exit → error.code
            // holds the exit code; timeout/kill → error.code is null but
            // error.signal is set. All three must be distinguished — a
            // signal-killed process must never be reported as `code: 0`.
            // Best-effort group reap: grandchildren that outlived the shell
            // would otherwise keep running as orphans.
            try {
              if (childProc?.pid) process.kill(-childProc.pid, 'SIGKILL');
            } catch { /* group already gone (ESRCH) or unsupported platform */ }
            const rawCode = (error as any)?.code;
            resolve({
              stdout: stdout || '',
              stderr: stderr || '',
              code: error == null ? 0 : (typeof rawCode === 'number' ? rawCode : null),
              signal: (error as any)?.signal ?? null
            });
          });
        });

        const stdout = execResult.stdout.trim();
        const stderr = execResult.stderr.trim();
        const outputParts: string[] = [];

        if (stdout) outputParts.push(`stdout:\n${stdout.slice(0, 8000)}`);
        if (stderr) outputParts.push(`stderr:\n${stderr.slice(0, 2000)}`);
        if (execResult.signal) outputParts.push(`signal: ${execResult.signal} (command was terminated — e.g. timeout)`);

        const failed = execResult.code !== 0 || !!execResult.signal;
        if (failed) {
          outputParts.push(`code: ${execResult.code ?? 'killed'} — command FAILED`);
        } else if (outputParts.length === 0) {
          outputParts.push('(no output)');
        }

        resultStr = outputParts.join('\n') + (failed ? '' : `\ncode: 0`);
        tokens += resultStr.length / 4;
        break;
      }

      default:
        throw new Error(`MCP tool "${toolName}" is not registered on this server.`);
    }

    return {
      success: true,
      result: resultStr,
      tokensConsumed: Math.round(tokens)
    };
  } catch (error: any) {
    return {
      success: false,
      result: error.message || 'Unknown MCP error',
      tokensConsumed: 50
    };
  }
}
