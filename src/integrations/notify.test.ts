import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { isWithinQuietHours, notifyFeishu } from './notify';

const TEST_DB = path.resolve(process.cwd(), 'data-notify-test.db');

describe('D1: Notification System & Quiet Hours', () => {
  let server: http.Server;
  let baseUrl: string;
  let sqlite: any;

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    process.env.DB_PATH = TEST_DB;
    vi.resetModules();

    sqlite = await import('../db/sqlite');
    sqlite.initDb();

    const boardRoutesMod = await import('../routes/board');
    const app = express();
    app.use(express.json());
    app.use('/api/boards', boardRoutesMod.default);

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
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  describe('isWithinQuietHours', () => {
    it('correctly handles overnight quiet periods (e.g. 22:00-08:00)', () => {
      const quiet = '22:00-08:00';
      const lateNight = new Date('2026-10-22T23:30:00');
      const earlyMorning = new Date('2026-10-22T05:15:00');
      const daytime = new Date('2026-10-22T14:00:00');

      expect(isWithinQuietHours(quiet, lateNight)).toBe(true);
      expect(isWithinQuietHours(quiet, earlyMorning)).toBe(true);
      expect(isWithinQuietHours(quiet, daytime)).toBe(false);
    });

    it('correctly handles daytime quiet periods (e.g. 12:00-14:00)', () => {
      const quiet = '12:00-14:00';
      const noon = new Date('2026-10-22T12:30:00');
      const evening = new Date('2026-10-22T19:00:00');

      expect(isWithinQuietHours(quiet, noon)).toBe(true);
      expect(isWithinQuietHours(quiet, evening)).toBe(false);
    });

    it('returns false for invalid or empty formats', () => {
      expect(isWithinQuietHours('')).toBe(false);
      expect(isWithinQuietHours('invalid')).toBe(false);
    });
  });

  describe('notifyFeishu Settings Guard', () => {
    it('returns false when no webhook URL is configured', async () => {
      sqlite.setSetting('feishu_webhook_url', '');
      const sent = await notifyFeishu('Test Title', ['Line 1']);
      expect(sent).toBe(false);
    });

    it('skips notification when notifications_enabled is set to false', async () => {
      sqlite.setSetting('feishu_webhook_url', 'http://127.0.0.1:9999/dummy-hook');
      sqlite.setSetting('notifications_enabled', 'false');

      const sent = await notifyFeishu('Test Title', ['Line 1']);
      expect(sent).toBe(false);

      // Restore
      sqlite.setSetting('notifications_enabled', 'true');
    });

    it('skips notification when currently in quiet hours', async () => {
      sqlite.setSetting('feishu_webhook_url', 'http://127.0.0.1:9999/dummy-hook');
      // Set quiet hours spanning 24h: 00:00-23:59
      sqlite.setSetting('notifications_quiet_hours', '00:00-23:59');

      const sent = await notifyFeishu('Test Title', ['Line 1']);
      expect(sent).toBe(false);

      // Restore
      sqlite.setSetting('notifications_quiet_hours', '');
    });
  });

  describe('Daily Digest API (POST /:boardId/daily-digest)', () => {
    it('computes daily digest summary correctly', async () => {
      const boardId = sqlite.createBoard({ title: 'Digest Board', agent_type: 'claude-developer' });
      sqlite.createCard({ board_id: boardId, title: 'In progress task', status: 'in_progress' });
      const doneCard = sqlite.createCard({ board_id: boardId, title: 'Done task today', status: 'done' });
      sqlite.updateCard(doneCard, { status: 'done' }); // sets updated_at to now

      const res = await fetch(`${baseUrl}/api/boards/${boardId}/daily-digest`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.ok).toBe(true);
      expect(data.stats).toBeDefined();
      expect(data.stats.completedToday).toBe(1);
      expect(data.stats.inProgress).toBe(1);
      expect(data.stats.blocked).toBe(0);
    });
  });
});
