import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import express from 'express';
import http from 'http';
import trendingRoutes from './trending';
import * as trendingService from '../services/trendingService';

describe('trending routes', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/trending', trendingRoutes);

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise(r => server.close(r));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('GET /api/trending/platforms returns available platforms', async () => {
    const res = await fetch(`${baseUrl}/api/trending/platforms`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.platforms)).toBe(true);
    expect(body.platforms.length).toBeGreaterThan(0);
  });

  it('GET /api/trending/items returns items from trendingService', async () => {
    vi.spyOn(trendingService, 'getTrendingItems').mockResolvedValue([
      {
        id: 'test_1',
        rank: 1,
        title: '测试热点条目',
        url: 'https://example.com',
        platform: 'github',
        platformName: 'GitHub Trending',
        category: 'tech',
        updatedAt: new Date().toISOString()
      }
    ]);

    const res = await fetch(`${baseUrl}/api/trending/items?platform=github`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].title).toBe('测试热点条目');
  });

  it('POST /api/trending/push-to-board validates required params', async () => {
    const res = await fetch(`${baseUrl}/api/trending/push-to-board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it('POST /api/trending/push-to-board calls service and returns card', async () => {
    const mockCard = { id: 'c_1', title: '热点卡片' };
    vi.spyOn(trendingService, 'pushItemToBoard').mockResolvedValue(mockCard as any);

    const res = await fetch(`${baseUrl}/api/trending/push-to-board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        boardId: 'board_123',
        item: { title: '热点卡片', url: 'https://test.com' }
      })
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.card).toEqual(mockCard);
  });
});
