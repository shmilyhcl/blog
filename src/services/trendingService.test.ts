import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  TRENDING_PLATFORMS,
  getTrendingItems,
  pushItemToBoard,
  dispatchItemToAgent,
  type TrendingItem
} from './trendingService';
import * as sqlite from '../db/sqlite';

describe('trendingService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('lists supported trending platforms across tech, innovation, and social categories', () => {
    expect(TRENDING_PLATFORMS.length).toBeGreaterThanOrEqual(8);
    const platformIds = TRENDING_PLATFORMS.map(p => p.id);
    expect(platformIds).toContain('github');
    expect(platformIds).toContain('juejin');
    expect(platformIds).toContain('hackernews');
    expect(platformIds).toContain('36kr');
    expect(platformIds).toContain('weibo');
  });

  it('pushItemToBoard creates a backlog card with metadata and tags', async () => {
    const mockCard = { id: 'card_123', title: '测试热点' };
    vi.spyOn(sqlite, 'createCard').mockReturnValue('card_123');
    vi.spyOn(sqlite, 'getCard').mockReturnValue(mockCard as any);

    const item: TrendingItem = {
      id: 'test_1',
      rank: 1,
      title: '重大开源 AI 模型发布',
      url: 'https://github.com/test/repo',
      hotScore: '⭐ 5.2k',
      platform: 'github',
      platformName: 'GitHub Trending',
      category: 'tech',
      updatedAt: new Date().toISOString()
    };

    const res = await pushItemToBoard({ boardId: 'board_1', item, priority: 1 });
    expect(res).toBe(mockCard);
    expect(sqlite.createCard).toHaveBeenCalledWith(expect.objectContaining({
      title: '重大开源 AI 模型发布',
      status: 'backlog',
      priority: 1,
      source: 'trending:github',
      external_url: 'https://github.com/test/repo'
    }));
  });

  it('dispatchItemToAgent starts an automated research run with structured goal', async () => {
    vi.spyOn(sqlite, 'createRun').mockReturnValue(undefined as any);

    const item: TrendingItem = {
      id: 'test_2',
      rank: 2,
      title: '新一代技术架构探讨',
      url: 'https://36kr.com/p/12345',
      platform: '36kr',
      platformName: '36氪热榜',
      category: 'innovation',
      updatedAt: new Date().toISOString()
    };

    const res = await dispatchItemToAgent({ item, workingDir: 'assets/knowledge' });
    expect(res.run).toBeDefined();
    expect(res.run.agentType).toBe('task-automation');
    expect(sqlite.createRun).toHaveBeenCalledWith(expect.objectContaining({
      agentType: 'task-automation',
      workingDir: 'assets/knowledge',
      targetGoal: expect.stringContaining('新一代技术架构探讨')
    }));
  });
});
