/**
 * Trending Service — Aggregates real-time TOP / Trending data from multiple
 * tech, developer, innovation, and social platforms.
 *
 * Built-in direct high-availability fetchers:
 *  - GitHub Trending / Top Stars
 *  - 掘金技术热榜 (Juejin)
 *  - Hacker News Top Stories
 *  - V2EX 热门话题
 *  - 36氪商业科技热榜
 *  - 少数派精选 (SSPAI)
 *  - 微博实时热搜 (Weibo)
 *  - 百度实时热搜 (Baidu)
 *  - Bilibili 热门榜单 (B站)
 *
 * Also supports optional DailyHotApi / custom aggregator integration via setting `dailyhot_api_url`.
 */

import { getSetting, createCard, getCard, updateCard, createKnowledgeDoc, createRun } from '../db/sqlite';
import { runTaskAgentStep } from '../agentRunner';
import { fetchUrl } from '../knowledge/collector';

export type TrendingCategory = 'tech' | 'innovation' | 'social';

export interface TrendingPlatform {
  id: string;
  name: string;
  category: TrendingCategory;
  icon: string;
  description: string;
  officialUrl: string;
}

export interface TrendingItem {
  id: string;
  rank: number;
  title: string;
  url: string;
  hotScore?: string;
  desc?: string;
  author?: string;
  platform: string;
  platformName: string;
  category: TrendingCategory;
  updatedAt: string;
}

export const TRENDING_PLATFORMS: TrendingPlatform[] = [
  {
    id: 'github',
    name: 'GitHub Trending',
    category: 'tech',
    icon: 'Github',
    description: '全球开发者热门开源项目与近期星标爆发榜',
    officialUrl: 'https://github.com/trending',
  },
  {
    id: 'juejin',
    name: '掘金技术榜',
    category: 'tech',
    icon: 'Code2',
    description: '国内开发者前沿技术实践与热榜文章',
    officialUrl: 'https://juejin.cn',
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    category: 'tech',
    icon: 'Terminal',
    description: '国际极客社区顶流新闻与开源讨论',
    officialUrl: 'https://news.ycombinator.com',
  },
  {
    id: 'v2ex',
    name: 'V2EX 热议',
    category: 'tech',
    icon: 'MessageSquareCode',
    description: '程序员与极客实时最热讨论话题',
    officialUrl: 'https://www.v2ex.com',
  },
  {
    id: '36kr',
    name: '36氪热榜',
    category: 'innovation',
    icon: 'TrendingUp',
    description: '科技前沿、创投动态与商业洞察',
    officialUrl: 'https://36kr.com',
  },
  {
    id: 'sspai',
    name: '少数派',
    category: 'innovation',
    icon: 'Compass',
    description: '生产力工具、数码生活与效率软件精选',
    officialUrl: 'https://sspai.com',
  },
  {
    id: 'weibo',
    name: '微博热搜',
    category: 'social',
    icon: 'Flame',
    description: '实时突发与社会热点全网风向标',
    officialUrl: 'https://weibo.com',
  },
  {
    id: 'baidu',
    name: '百度热搜',
    category: 'social',
    icon: 'Search',
    description: '全网搜索指数与关注度榜单',
    officialUrl: 'https://top.baidu.com',
  },
  {
    id: 'bilibili',
    name: 'B站热门',
    category: 'social',
    icon: 'Video',
    description: '年轻人文化、数码科技与视听热点',
    officialUrl: 'https://www.bilibili.com/v/popular/all',
  },
];

// In-memory cache: platformId -> { items, timestamp }
const cacheMap = new Map<string, { items: TrendingItem[]; at: number }>();
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 mins

// ─── Fetchers ─────────────────────────────────────────────────────────────

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// 1. GitHub
async function fetchGitHubTrending(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout(
    'https://api.github.com/search/repositories?q=stars:>500&sort=stars&order=desc&per_page=20',
    { headers: { 'User-Agent': 'DualAgentOrchestrator' } }
  );
  if (!res.ok) throw new Error(`GitHub API error: ${res.status}`);
  const data = await res.json();
  const now = new Date().toISOString();
  return (data.items || []).map((repo: any, idx: number) => ({
    id: `gh_${repo.id}`,
    rank: idx + 1,
    title: repo.full_name,
    url: repo.html_url,
    hotScore: `⭐ ${(repo.stargazers_count || 0).toLocaleString()}`,
    desc: repo.description || '暂无描述',
    author: repo.owner?.login,
    platform: 'github',
    platformName: 'GitHub Trending',
    category: 'tech',
    updatedAt: now,
  }));
}

// 2. 掘金
async function fetchJuejinHot(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout(
    'https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&count=20',
    { headers: { 'Content-Type': 'application/json' } }
  );
  if (!res.ok) throw new Error(`Juejin API error: ${res.status}`);
  const data = await res.json();
  const now = new Date().toISOString();
  return (data.data || []).map((item: any, idx: number) => {
    const c = item.content || {};
    return {
      id: `jj_${c.content_id || idx}`,
      rank: idx + 1,
      title: c.title || '未知文章',
      url: `https://juejin.cn/post/${c.content_id}`,
      hotScore: item.counter ? `🔥 ${item.counter.hot_index || item.counter.view_count || ''}` : undefined,
      desc: c.brief || undefined,
      author: item.author?.name,
      platform: 'juejin',
      platformName: '掘金技术榜',
      category: 'tech',
      updatedAt: now,
    };
  });
}

// 3. Hacker News
async function fetchHackerNewsTop(): Promise<TrendingItem[]> {
  const idRes = await fetchWithTimeout('https://hacker-news.firebaseio.com/v0/topstories.json');
  if (!idRes.ok) throw new Error(`HackerNews API error: ${idRes.status}`);
  const ids: number[] = await idRes.json();
  const topIds = ids.slice(0, 15);

  const now = new Date().toISOString();
  const promises = topIds.map(async (id, idx) => {
    try {
      const itemRes = await fetchWithTimeout(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, {}, 5000);
      if (!itemRes.ok) return null;
      const item = await itemRes.json();
      if (!item || !item.title) return null;
      return {
        id: `hn_${item.id}`,
        rank: idx + 1,
        title: item.title,
        url: item.url || `https://news.ycombinator.com/item?id=${item.id}`,
        hotScore: `▲ ${item.score || 0} (${item.descendants || 0} 条讨论)`,
        author: item.by,
        platform: 'hackernews',
        platformName: 'Hacker News',
        category: 'tech',
        updatedAt: now,
      } as TrendingItem;
    } catch {
      return null;
    }
  });

  const results = await Promise.all(promises);
  return results.filter((r): r is TrendingItem => r !== null);
}

// 4. V2EX
async function fetchV2exHot(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout('https://www.v2ex.com/api/topics/hot.json');
  if (!res.ok) throw new Error(`V2EX API error: ${res.status}`);
  const data = await res.json();
  const now = new Date().toISOString();
  return (Array.isArray(data) ? data : []).slice(0, 20).map((t: any, idx: number) => ({
    id: `v2_${t.id}`,
    rank: idx + 1,
    title: t.title,
    url: t.url || `https://www.v2ex.com/t/${t.id}`,
    hotScore: `💬 ${t.replies || 0} 回复 [${t.node?.title || '节点'}]`,
    desc: t.content ? t.content.slice(0, 120) : undefined,
    author: t.member?.username,
    platform: 'v2ex',
    platformName: 'V2EX 热议',
    category: 'tech',
    updatedAt: now,
  }));
}

// 5. 36Kr
async function fetch36KrHot(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout('https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ partner_id: 'wap', param: { siteId: 1, platformId: 2 } }),
  });
  if (!res.ok) throw new Error(`36Kr API error: ${res.status}`);
  const data = await res.json();
  const list = data.data?.hotRankList || [];
  const now = new Date().toISOString();
  return list.slice(0, 20).map((item: any, idx: number) => {
    const mat = item.templateMaterial || {};
    return {
      id: `36kr_${mat.itemId || idx}`,
      rank: idx + 1,
      title: mat.widgetTitle || mat.title || '科技要闻',
      url: `https://36kr.com/p/${mat.itemId}`,
      hotScore: mat.readCount ? `🔥 阅读 ${mat.readCount}` : undefined,
      author: mat.authorName,
      platform: '36kr',
      platformName: '36氪热榜',
      category: 'innovation',
      updatedAt: now,
    };
  });
}

// 6. 少数派 (SSPAI)
async function fetchSspaiHot(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout('https://sspai.com/api/v1/article/index/page/get?limit=20&offset=0');
  if (!res.ok) throw new Error(`SSPAI API error: ${res.status}`);
  const data = await res.json();
  const list = data.data || [];
  const now = new Date().toISOString();
  return list.map((item: any, idx: number) => ({
    id: `sspai_${item.id}`,
    rank: idx + 1,
    title: item.title,
    url: `https://sspai.com/post/${item.id}`,
    hotScore: `❤️ ${item.like_count || 0} 赞 (${item.comment_count || 0} 评)`,
    desc: item.summary || undefined,
    author: item.author?.nickname,
    platform: 'sspai',
    platformName: '少数派',
    category: 'innovation',
    updatedAt: now,
  }));
}

// 7. 微博热搜
async function fetchWeiboHot(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout('https://weibo.com/ajax/side/hotSearch', {
    headers: {
      'Referer': 'https://weibo.com',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    },
  });
  if (!res.ok) throw new Error(`Weibo API error: ${res.status}`);
  const data = await res.json();
  const list = data.data?.realtime || [];
  const now = new Date().toISOString();
  return list.slice(0, 25).map((item: any, idx: number) => {
    const word = item.word || item.note || '';
    return {
      id: `wb_${idx}_${encodeURIComponent(word.slice(0, 10))}`,
      rank: item.realpos || idx + 1,
      title: word,
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(item.word_scheme || word)}`,
      hotScore: item.num ? `🔥 ${(item.num / 10000).toFixed(1)} 万` : item.label_name || undefined,
      platform: 'weibo',
      platformName: '微博热搜',
      category: 'social',
      updatedAt: now,
    };
  });
}

// 8. 百度热搜
async function fetchBaiduHot(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout('https://top.baidu.com/api/board?platform=wise&tab=realtime', {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error(`Baidu API error: ${res.status}`);
  const data = await res.json();
  const cards = data.data?.cards || [];
  let rawList: any[] = [];
  for (const card of cards) {
    if (Array.isArray(card.content)) {
      for (const sub of card.content) {
        if (Array.isArray(sub.content)) rawList.push(...sub.content);
        else if (sub.word) rawList.push(sub);
      }
    }
  }
  const now = new Date().toISOString();
  return rawList.slice(0, 25).map((item: any, idx: number) => ({
    id: `bd_${idx}_${encodeURIComponent(item.word || '')}`,
    rank: item.index || idx + 1,
    title: item.word || '热搜事件',
    url: item.rawUrl || item.url || `https://www.baidu.com/s?wd=${encodeURIComponent(item.word || '')}`,
    hotScore: item.hotScore ? `🔥 ${item.hotScore}` : item.hotTag ? `[${item.hotTag}]` : undefined,
    desc: item.desc || undefined,
    platform: 'baidu',
    platformName: '百度热搜',
    category: 'social',
    updatedAt: now,
  }));
}

// 9. 哔哩哔哩
async function fetchBilibiliPopular(): Promise<TrendingItem[]> {
  const res = await fetchWithTimeout('https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1', {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error(`Bilibili API error: ${res.status}`);
  const data = await res.json();
  const list = data.data?.list || [];
  const now = new Date().toISOString();
  return list.slice(0, 20).map((v: any, idx: number) => ({
    id: `bili_${v.bvid || v.aid || idx}`,
    rank: idx + 1,
    title: v.title,
    url: v.short_link_v2 || `https://www.bilibili.com/video/${v.bvid}`,
    hotScore: `▶ ${(v.stat?.view ? (v.stat.view / 10000).toFixed(1) + '万' : '')} (💬 ${v.stat?.danmaku || 0})`,
    desc: v.desc ? v.desc.slice(0, 100) : undefined,
    author: v.owner?.name,
    platform: 'bilibili',
    platformName: 'B站热门',
    category: 'social',
    updatedAt: now,
  }));
}

// ─── Custom DailyHot Bridge ────────────────────────────────────────────────

async function fetchFromDailyHot(node: string): Promise<TrendingItem[]> {
  const baseUrl = getSetting('dailyhot_api_url', process.env.DAILYHOT_API_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return [];

  const res = await fetchWithTimeout(`${baseUrl}/${node}`, {}, 6000);
  if (!res.ok) return [];
  const json = await res.json();
  const list = Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : [];
  const now = new Date().toISOString();

  return list.slice(0, 25).map((item: any, idx: number) => ({
    id: `dh_${node}_${idx}`,
    rank: idx + 1,
    title: item.title || item.name || '',
    url: item.url || item.link || item.mobileUrl || '',
    hotScore: item.hot ? `🔥 ${item.hot}` : undefined,
    desc: item.desc || undefined,
    author: item.author || undefined,
    platform: node,
    platformName: `今日热榜 - ${node}`,
    category: 'social',
    updatedAt: now,
  }));
}

// ─── Main Aggregator ───────────────────────────────────────────────────────

export async function getTrendingItems(platformId?: string, category?: TrendingCategory, forceRefresh = false): Promise<TrendingItem[]> {
  if (platformId) {
    const cached = cacheMap.get(platformId);
    if (!forceRefresh && cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.items;
    }

    let items: TrendingItem[] = [];
    try {
      switch (platformId) {
        case 'github': items = await fetchGitHubTrending(); break;
        case 'juejin': items = await fetchJuejinHot(); break;
        case 'hackernews': items = await fetchHackerNewsTop(); break;
        case 'v2ex': items = await fetchV2exHot(); break;
        case '36kr': items = await fetch36KrHot(); break;
        case 'sspai': items = await fetchSspaiHot(); break;
        case 'weibo': items = await fetchWeiboHot(); break;
        case 'baidu': items = await fetchBaiduHot(); break;
        case 'bilibili': items = await fetchBilibiliPopular(); break;
        default:
          items = await fetchFromDailyHot(platformId);
          break;
      }
      if (items.length > 0) {
        cacheMap.set(platformId, { items, at: Date.now() });
      }
      return items;
    } catch (e: any) {
      console.warn(`[trendingService] Failed fetching ${platformId}:`, e.message);
      // Return stale cache if available
      if (cached?.items?.length) return cached.items;
      return [];
    }
  }

  // Fetch all or by category in parallel
  const targetPlatforms = TRENDING_PLATFORMS.filter(p => !category || p.category === category);
  const results = await Promise.allSettled(
    targetPlatforms.map(p => getTrendingItems(p.id, undefined, forceRefresh))
  );

  const merged: TrendingItem[] = [];
  results.forEach((r) => {
    if (r.status === 'fulfilled') {
      merged.push(...r.value);
    }
  });

  return merged;
}

// ─── Downstream Actions: Board, Agent, Knowledge ───────────────────────────

export async function pushItemToBoard(input: {
  boardId: string;
  item: TrendingItem;
  sprintId?: string | null;
  priority?: number;
}): Promise<any> {
  const { boardId, item, sprintId, priority = 2 } = input;
  const description = [
    `### 来源平台: ${item.platformName}`,
    `- 原文链接: [${item.title}](${item.url})`,
    item.hotScore ? `- 当前热度: ${item.hotScore}` : null,
    item.author ? `- 发布者/作者: ${item.author}` : null,
    item.desc ? `\n> ${item.desc}` : null,
    `\n---\n*一键从全网 TOP 热点聚合导入*`,
  ].filter(Boolean).join('\n');

  const cardId = createCard({
    board_id: boardId,
    title: item.title,
    description,
    status: 'backlog',
    priority,
    sprint_id: sprintId ?? undefined,
    tags: ['热点', item.platformName, item.category],
    source: `trending:${item.platform}`,
    external_url: item.url,
  });

  return getCard(cardId);
}

export async function dispatchItemToAgent(input: {
  item: TrendingItem;
  workingDir?: string;
  boardId?: string;
  sprintId?: string | null;
}): Promise<any> {
  const { item, workingDir = 'assets', boardId, sprintId } = input;
  const goal = `针对全网热点【${item.title}】(${item.platformName}) 进行深度调研分析。\n目标链接：${item.url}\n要求：\n1. 抓取并解析文章/项目核心内容与背景；\n2. 提取核心观点、技术要点与市场影响；\n3. 输出结构化 Markdown 调研分析报告并保存至 knowledge 目录。`;

  const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const now = new Date().toISOString();
  const run: any = {
    id: runId,
    agentType: 'task-automation',
    targetGoal: goal,
    status: 'running',
    maxTime: 120,
    maxTokens: 20000,
    maxChats: 10,
    currentTokens: 0,
    currentChats: 0,
    createdAt: now,
    updatedAt: now,
    workingDir,
    agentMode: 'simulated',
  };

  createRun(run);

  setTimeout(() => {
    try {
      runTaskAgentStep(run.id);
    } catch (e: any) {
      console.error('[trending] Failed to runTaskAgentStep:', e.message);
    }
  }, 200);

  let card = null;
  if (boardId) {
    const cardId = createCard({
      board_id: boardId,
      sprint_id: sprintId ?? undefined,
      title: `[调研] ${item.title}`,
      description: `针对全网热点【${item.title}】(${item.platformName}) 进行 Agent 自动化深度调研。\n链接：${item.url}`,
      status: 'in_progress',
      priority: 2,
      tags: ['调研', '热点', item.platformName],
      source: `trending:${item.platform}`,
      external_url: item.url,
    });
    updateCard(cardId, {
      agent_run_id: run.id,
      agent_status: 'running',
    });
    card = getCard(cardId);
  }

  return { run, card };
}

export async function saveItemToKnowledge(item: TrendingItem): Promise<any> {
  // Use collector to fetch and convert to Markdown
  let fetched: any = { content: item.desc || '', title: item.title };
  try {
    fetched = await fetchUrl(item.url);
  } catch {
    // fallback if external fetch fails
  }

  const content = fetched.content || item.desc || `来源：${item.url}`;
  const title = item.title || fetched.title;
  const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  const doc = createKnowledgeDoc({
    id: docId,
    title,
    content,
    path: `trending/${item.platform}/${encodeURIComponent(item.title.slice(0, 30))}.md`,
    source: 'trending',
    sourceUrl: item.url,
    category: '热点资讯',
    tags: ['热点', item.platformName, item.category],
  });

  // Chunk + embed so the doc is actually retrievable — createKnowledgeDoc
  // only inserts the row (hasEmbedding stays 0 without this step).
  let chunks: number | undefined;
  let ingestError: string | undefined;
  try {
    const { ingestDocument } = await import('../knowledge/collector');
    const result = await ingestDocument(docId);
    chunks = result?.chunks;
    ingestError = result?.error;
  } catch (e: any) {
    ingestError = e?.message || String(e);
  }

  return { ...doc, chunks, ingestError };
}
