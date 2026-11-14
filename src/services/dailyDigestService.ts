/**
 * Daily digest scheduler — automates the two personal morning pushes:
 *
 *  1. Trending-source digest: fetch all subscribed platforms once a day,
 *     dedupe cross-platform duplicates, optionally filter by keywords, then
 *     push a grouped Feishu digest (reuses notifyFeishu quiet-hours logic).
 *  2. Board digest: the daily card stats summary (same lines as the manual
 *     POST /:boardId/daily-digest route), scheduled.
 *
 * Settings (free-form via POST /api/settings/kv):
 *   trending_digest_enabled      '1' to enable           (default off)
 *   trending_digest_time         'HH:MM' local time       (default '09:00')
 *   trending_digest_keywords     csv; keep only matching items (default: all)
 *   trending_digest_platforms    csv platform ids         (default: all)
 *   trending_digest_per_platform max items per platform   (default 3)
 *   trending_digest_last_sent    bookkeeping date, do not set manually
 *   board_digest_enabled / board_digest_time / board_digest_last_sent
 *
 * Each digest fires at most once per local day; the scheduler ticks every
 * minute and never throws.
 */
import { getSetting, setSetting, listBoards, listCards, checkCardDependencies, listAgentNodes, listFleetEvents } from '../db/sqlite';
import { notifyFeishu } from '../integrations/notify';
import { getTrendingItems, TRENDING_PLATFORMS, TrendingItem } from './trendingService';

// ─── Title similarity for cross-platform dedup ─────────────────────────────

function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** Dice coefficient over character bigrams — robust for Chinese titles. */
export function titleSimilarity(a: string, b: string): number {
  const x = bigrams(normalizeTitle(a));
  const y = bigrams(normalizeTitle(b));
  if (x.size === 0 || y.size === 0) return 0;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter++;
  return (2 * inter) / (x.size + y.size);
}

const DUPLICATE_THRESHOLD = 0.6;

/** Drop later items whose title is near-identical to an already-kept item. */
export function dedupeTrendingItems(items: TrendingItem[]): TrendingItem[] {
  const kept: TrendingItem[] = [];
  for (const item of items) {
    if (kept.some(k => titleSimilarity(k.title, item.title) > DUPLICATE_THRESHOLD)) continue;
    kept.push(item);
  }
  return kept;
}

// ─── Trending digest ───────────────────────────────────────────────────────

function csvSetting(key: string): string[] {
  return getSetting(key, '').split(/[，,]/).map(s => s.trim()).filter(Boolean);
}

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Local-day key of a stored ISO timestamp (cards store UTC ISO — the digest
 *  semantics are "local today", so 00:00–08:00 CST entries must still count). */
function localDayOfIso(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : localDateKey(d);
}

export interface TrendingDigestResult {
  ok: boolean;
  sent?: boolean;
  reason?: string;
  itemCount?: number;
}

/** Build the deduped, keyword-filtered, per-platform-capped digest lines. */
export async function buildTrendingDigestLines(): Promise<string[]> {
  const platformFilter = csvSetting('trending_digest_platforms');
  const keywords = csvSetting('trending_digest_keywords').map(k => k.toLowerCase());
  const perPlatform = Math.min(Math.max(Number(getSetting('trending_digest_per_platform', '3')) || 3, 1), 10);

  let items = await getTrendingItems();
  if (platformFilter.length > 0) {
    const allow = new Set(platformFilter);
    items = items.filter(i => allow.has(i.platform));
  }
  items = dedupeTrendingItems(items);

  let chosen = items;
  let keywordNote = '';
  if (keywords.length > 0) {
    const matched = items.filter(i => keywords.some(k => i.title.toLowerCase().includes(k)));
    if (matched.length < 5) {
      // Keyword hit too thin to be a useful digest — top up with general hits.
      const rest = items.filter(i => !matched.includes(i));
      chosen = [...matched, ...rest.slice(0, 5)];
      keywordNote = `（关键词命中 ${matched.length} 条，已补充其他热点）`;
    } else {
      chosen = matched;
    }
  }

  // Cap per platform, keep platform display order.
  const perPlatformCount = new Map<string, number>();
  chosen = chosen.filter(i => {
    const c = (perPlatformCount.get(i.platform) || 0) + 1;
    perPlatformCount.set(i.platform, c);
    return c <= perPlatform;
  });
  chosen = chosen.slice(0, 24);

  const platformOrder = new Map(TRENDING_PLATFORMS.map(p => [p.id, p.name]));
  const byPlatform = new Map<string, TrendingItem[]>();
  for (const i of chosen) {
    if (!byPlatform.has(i.platform)) byPlatform.set(i.platform, []);
    byPlatform.get(i.platform)!.push(i);
  }

  const lines: string[] = [];
  if (keywordNote) lines.push(keywordNote);
  for (const [platformId, list] of byPlatform) {
    const name = platformOrder.get(platformId) || platformId;
    for (const i of list) {
      const hot = i.hotScore ? `（${i.hotScore}）` : '';
      lines.push(`**【${name}】** [${i.title}](${i.url})${hot}`);
    }
  }
  return lines;
}

/**
 * 舰队日报（24h）——晨报尾部并入：昨日交付/进行中/等待澄清、异常处理计数、
 * 各节点额度余量。数据纯 sqlite 查询，不烧 LLM；失败静默（晨报主体不受影响）。
 */
async function buildFleetDigestLines(): Promise<string[]> {
  try {
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    let done24 = 0; let running = 0; let waiting = 0;
    for (const b of listBoards()) {
      for (const c of listCards(b.id)) {
        if (c.status === 'done' && c.updated_at && Date.parse(c.updated_at) > dayAgo) done24++;
        if (c.agent_status === 'running') running++;
        if (c.clarify_state === 'waiting') waiting++;
      }
    }
    const events = listFleetEvents(30).filter(e => Date.parse(e.created_at) > dayAgo);
    const retryCount = events.filter(e => e.kind === 'e8_retry').length;
    const stallCount = events.filter(e => e.kind === 'watchdog_stall').length;
    const waitCount = events.filter(e => e.kind === 'clarify_wait').length;
    const quotaLines = listAgentNodes()
      .filter(n => n.transport === 'ssh' || n.daily_max_cost_usd > 0)
      .slice(0, 3)
      .map(n => {
        const rem = n.daily_max_cost_usd > 0 ? `剩余 $${Math.max(0, n.daily_max_cost_usd - n.used_cost_usd_today).toFixed(2)}` : '额度不限';
        return `- ${n.name}：${n.status === 'online' ? '🟢' : '⛔'} ${rem}（今日 ${n.used_runs_today} 次派发）`;
      });
    if (done24 === 0 && running === 0 && waiting === 0 && events.length === 0) return [];
    const lines = ['**🚢 舰队日报（24h）**', `- 已交付 ${done24} 张 · 进行中 ${running} · 等待澄清 ${waiting}`];
    if (retryCount || stallCount || waitCount) lines.push(`- 异常处理：换机重试 ${retryCount} · 停滞告警 ${stallCount} · 新增待澄清 ${waitCount}`);
    lines.push(...quotaLines);
    return lines;
  } catch {
    return [];
  }
}

export async function sendTrendingDigest(force = false, now: Date = new Date()): Promise<TrendingDigestResult> {
  if (!force && getSetting('trending_digest_enabled', '') !== '1') {
    return { ok: false, reason: 'disabled' };
  }
  try {
    const digestLines = await buildTrendingDigestLines();
    const fleetLines = await buildFleetDigestLines();
    const lines = [...digestLines, ...(fleetLines.length > 0 ? ['', ...fleetLines] : [])];
    if (lines.length === 0) return { ok: false, reason: 'no items' };
    const sent = await notifyFeishu('📰 信息源晨报', lines, { success: true });
    // Record against the scheduler's tick time, not the wall clock — the
    // once-per-day gate compares this value with the tick's date.
    setSetting('trending_digest_last_sent', localDateKey(now));
    return { ok: true, sent, itemCount: lines.length };
  } catch (e: any) {
    return { ok: false, reason: e?.message || String(e) };
  }
}

// ─── Board digest ──────────────────────────────────────────────────────────

export interface BoardDigestResult {
  ok: boolean;
  sent?: boolean;
  reason?: string;
  stats?: { completedToday: number; inProgress: number; blocked: number };
}

export async function sendBoardDailyDigest(boardId: string): Promise<BoardDigestResult> {
  try {
    const boards = listBoards();
    const board = boards.find(b => b.id === boardId);
    if (!board) return { ok: false, reason: 'board not found' };
    const cards = listCards(board.id);
    const today = localDateKey(new Date());
    const completedToday = cards.filter(c => c.status === 'done' && localDayOfIso(c.updated_at) === today);
    const inProgress = cards.filter(c => c.status === 'in_progress');
    const blocked = cards.filter(c => c.status !== 'done' && checkCardDependencies(c.id).blocked);

    const lines = [
      `**今日已交付:** ${completedToday.length} 张卡片`,
      `**当前进行中:** ${inProgress.length} 张卡片`,
      `**前置受阻卡片:** ${blocked.length} 张卡片`,
    ];
    if (blocked.length > 0) {
      lines.push(`**受阻明细:** ${blocked.map(b => b.title).slice(0, 5).join('、')}`);
    }
    const sent = await notifyFeishu(`看板每日晨报摘要：${board.title}`, lines, { success: true });
    return { ok: true, sent, stats: { completedToday: completedToday.length, inProgress: inProgress.length, blocked: blocked.length } };
  } catch (e: any) {
    return { ok: false, reason: e?.message || String(e) };
  }
}

// ─── Scheduler ─────────────────────────────────────────────────────────────

function isDue(timeSettingKey: string, lastSentKey: string, now: Date): boolean {
  const configured = getSetting(timeSettingKey, '09:00');
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return hhmm >= configured && getSetting(lastSentKey, '') !== localDateKey(now);
}

/** Tick body — runs both digests when due. Never throws. */
export async function checkAndRunDueDigests(now: Date = new Date()): Promise<void> {
  if (getSetting('trending_digest_enabled', '') === '1'
    && isDue('trending_digest_time', 'trending_digest_last_sent', now)) {
    const r = await sendTrendingDigest(true, now);
    if (!r.ok) {
      // Record the attempt so a failing source doesn't retry every minute
      // all day; the manual trigger still works for a forced retry.
      setSetting('trending_digest_last_sent', localDateKey(now));
    }
  }
  if (getSetting('board_digest_enabled', '') === '1'
    && isDue('board_digest_time', 'board_digest_last_sent', now)) {
    for (const board of listBoards()) {
      await sendBoardDailyDigest(board.id);
    }
    setSetting('board_digest_last_sent', localDateKey(now));
  }
}

let schedulerStarted = false;

/** Start the once-a-minute digest tick (idempotent, unref'd). */
export function startDailyDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const timer = setInterval(() => {
    void checkAndRunDueDigests().catch(e => {
      console.warn('[dailyDigest] tick failed:', e?.message || e);
    });
  }, 60_000);
  timer.unref?.();
}
