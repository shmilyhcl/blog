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
    name: 'write_file',
    description: 'Create or overwrite files in the project directory.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Absolute or relative file path' },
        content: { type: 'string', description: 'Text contents to write' }
      },
      required: ['filename', 'content']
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

  const result = await withRetry(async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const res = await fetch(apiUrl, { signal: controller.signal });
      clearTimeout(timeoutId);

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
    } catch (error: any) {
      clearTimeout(timeoutId);
      console.error(`[MCP] Dev.to fetch failed: ${error.message}`);
      return [];
    }
  }, 2, 'Dev.to');

  // Cache the result
  setCached(cacheKey, result, 5 * 60 * 1000);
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
    const topIdsRes = await fetch('https://hacker-news.firebaseio.com/v0/topstories.json');
    const topIds: number[] = await topIdsRes.json();
    const idsToFetch = topIds.slice(0, Math.min(count * 3, 60)); // fetch more to filter for AI relevance

    // Step 2: Fetch individual items in parallel (limit concurrency)
    const items: HNItem[] = [];
    const batchSize = 10;
    for (let i = 0; i < idsToFetch.length; i += batchSize) {
      const batch = idsToFetch.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map(id =>
          fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`).then(r => r.json())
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
    // Return helpful info so the agent knows what happened
    return [{
      id: `gh-error-${Date.now()}`,
      source: 'GitHub Trending',
      title: 'GitHub Trending unavailable',
      content: `Could not fetch GitHub Trending page (${errMsg}). This may be due to network restrictions. Try using the Dev.to or Hacker News sources instead.`,
      timestamp: new Date().toISOString(),
      url: 'https://github.com/trending',
      author: '',
      tags: ''
    }];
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

        // Resolve the target path: absolute paths are honored as-is;
        // relative paths are resolved against the configured working directory.
        const target = path.isAbsolute(args.filename)
          ? path.resolve(args.filename)
          : path.resolve(baseDir, args.filename);

        // Ensure parent directory exists
        if (!fs.existsSync(path.dirname(target))) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
        }

        fs.writeFileSync(target, args.content, 'utf8');
        resultStr = `Successfully wrote ${args.content.length} characters to file '${target}'.`;
        tokens += 80;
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

        // Execute the real command
        console.log(`[MCP] execute_bash_command: "${cmd}" (cwd: ${cwdDisplay})`);

        const execResult = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
          exec(cmd, {
            cwd: workingDir || process.cwd(),
            timeout: 30000,
            maxBuffer: 1024 * 1024, // 1MB buffer
            env: { ...process.env, FORCE_COLOR: '0' }
          }, (error, stdout, stderr) => {
            resolve({
              stdout: stdout || '',
              stderr: stderr || '',
              code: error?.code != null ? 1 : 0
            });
          });
        });

        const stdout = execResult.stdout.trim();
        const stderr = execResult.stderr.trim();
        const outputParts: string[] = [];

        if (stdout) outputParts.push(`stdout:\n${stdout.slice(0, 8000)}`);
        if (stderr) outputParts.push(`stderr:\n${stderr.slice(0, 2000)}`);
        if (outputParts.length === 0) outputParts.push('(no output)');

        resultStr = outputParts.join('\n') + `\ncode: ${execResult.code}`;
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
