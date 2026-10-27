import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  settings: {} as Record<string, string>,
  notifyCalls: [] as Array<{ title: string; lines: string[] }>,
  trendingItems: [] as any[],
}));

vi.mock('../db/sqlite', () => ({
  getSetting: vi.fn((key: string, def: string) => (key in state.settings ? state.settings[key] : def)),
  setSetting: vi.fn((key: string, value: string) => { state.settings[key] = value; }),
  listBoards: vi.fn(() => [{ id: 'b1', title: '看板一' }]),
  listCards: vi.fn(() => []),
  checkCardDependencies: vi.fn(() => ({ blocked: false, blockingCards: [] })),
}));

vi.mock('../integrations/notify', () => ({
  notifyFeishu: vi.fn(async (title: string, lines: string[]) => {
    state.notifyCalls.push({ title, lines });
    return true;
  }),
}));

vi.mock('./trendingService', () => ({
  TRENDING_PLATFORMS: [
    { id: 'github', name: 'GitHub' },
    { id: 'weibo', name: '微博' },
  ],
  getTrendingItems: vi.fn(async () => state.trendingItems),
}));

import {
  titleSimilarity,
  dedupeTrendingItems,
  sendTrendingDigest,
  checkAndRunDueDigests,
} from './dailyDigestService';

function item(platform: string, title: string, rank = 1) {
  return {
    id: `${platform}-${rank}`, rank, title, url: `https://x/${platform}/${rank}`,
    platform, platformName: platform, category: 'tech', updatedAt: '',
  } as any;
}

beforeEach(() => {
  state.settings = {};
  state.notifyCalls = [];
  state.trendingItems = [];
});

describe('titleSimilarity / dedupeTrendingItems', () => {
  it('treats near-identical titles (case/punctuation) as duplicates', () => {
    expect(titleSimilarity('OpenAI 发布 GPT-5！！', 'openai发布gpt-5')).toBeGreaterThan(0.6);
    expect(titleSimilarity('前端框架发布', '美联储加息25个基点')).toBeLessThan(0.3);
  });

  it('keeps the first occurrence across platforms', () => {
    const deduped = dedupeTrendingItems([
      item('github', 'Claude Code 重磅更新'),
      item('weibo', 'Claude Code 重磅更新!'),
      item('36kr', '完全不同的另一条新闻'),
    ]);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].platform).toBe('github');
  });
});

describe('sendTrendingDigest', () => {
  it('skips when disabled and sends grouped lines when forced', async () => {
    const skipped = await sendTrendingDigest(false);
    expect(skipped.ok).toBe(false);
    expect(skipped.reason).toBe('disabled');

    state.trendingItems = [
      item('github', 'AI Agent 框架发布'),
      item('weibo', 'AI Agent 框架发布（全平台刷屏）'),
      item('weibo', '某明星新剧开播'),
    ];
    const r = await sendTrendingDigest(true);
    expect(r.ok).toBe(true);
    expect(r.itemCount).toBe(2);
    expect(state.notifyCalls).toHaveLength(1);
    expect(state.notifyCalls[0].title).toContain('信息源晨报');
    // cross-platform duplicate dropped
    expect(state.notifyCalls[0].lines.some(l => l.includes('某明星新剧开播'))).toBe(true);
    expect(state.notifyCalls[0].lines.filter(l => l.includes('AI Agent 框架发布'))).toHaveLength(1);
    expect(state.settings.trending_digest_last_sent).toBeTruthy();
  });

  it('returns no-items without notifying', async () => {
    const r = await sendTrendingDigest(true);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('no items');
    expect(state.notifyCalls).toHaveLength(0);
  });

  it('filters by keywords and tops up when the hit set is thin', async () => {
    state.settings.trending_digest_keywords = 'AI,Agent';
    state.trendingItems = [
      item('github', 'AI 编程助手测评'),
      item('weibo', '美食探店视频爆火'),
      item('weibo', '旅游旺季来临'),
    ];
    const r = await sendTrendingDigest(true);
    expect(r.ok).toBe(true);
    const lines = state.notifyCalls[0].lines.join('\n');
    expect(lines).toContain('AI 编程助手测评');
    // keyword hit < 5 → supplement with general hits
    expect(lines).toContain('美食探店视频爆火');
  });
});

describe('checkAndRunDueDigests scheduling', () => {
  it('fires once per day at/after the configured time and not again after sending', async () => {
    state.settings.trending_digest_enabled = '1';
    state.settings.trending_digest_time = '09:00';
    state.trendingItems = [item('github', '某重大发布')];

    const at9 = new Date(2026, 9, 28, 9, 0, 0);
    await checkAndRunDueDigests(at9);
    expect(state.notifyCalls).toHaveLength(1);
    expect(state.settings.trending_digest_last_sent).toBe('2026-10-28');

    // A minute later — already sent today, must not fire again
    await checkAndRunDueDigests(new Date(2026, 9, 28, 9, 1, 0));
    expect(state.notifyCalls).toHaveLength(1);

    // Before the configured time on the next day — still silent
    await checkAndRunDueDigests(new Date(2026, 9, 29, 8, 59, 0));
    expect(state.notifyCalls).toHaveLength(1);
  });

  it('does nothing when not enabled', async () => {
    state.trendingItems = [item('github', '某重大发布')];
    await checkAndRunDueDigests(new Date(2026, 9, 28, 10, 0, 0));
    expect(state.notifyCalls).toHaveLength(0);
  });
});
