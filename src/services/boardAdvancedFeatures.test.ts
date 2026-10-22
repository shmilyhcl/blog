import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';

const TEST_DB = path.resolve(process.cwd(), 'data-advanced-features-test.db');

describe('Board Advanced Features: B2, B3, D2, C3, C2', () => {
  let server: http.Server;
  let baseUrl: string;
  let sqlite: any;

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    process.env.DB_PATH = TEST_DB;
    vi.resetModules();

    sqlite = await import('../db/sqlite');
    sqlite.initDb();

    const { boardDispatchQueue } = await import('./boardDispatchQueue');
    boardDispatchQueue._resetForTest();
    boardDispatchQueue.setExecutor(async (item) => {
      return { runId: `run-${item.cardId}`, executor: item.executor };
    });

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

  // ──────────────────────────────────────────────────────────────────────────
  // B2: Card Dependency Checking (depends_on)
  // ──────────────────────────────────────────────────────────────────────────
  describe('B2: Card Dependencies', () => {
    let boardId: string;
    let cardPre1: string;
    let cardPre2: string;
    let cardTarget: string;

    beforeAll(() => {
      boardId = sqlite.createBoard({ title: 'Dependency Board', agent_type: 'claude-developer' });
      cardPre1 = sqlite.createCard({ board_id: boardId, title: 'Database schema design', status: 'backlog' });
      cardPre2 = sqlite.createCard({ board_id: boardId, title: 'API contract definition', status: 'backlog' });
      cardTarget = sqlite.createCard({
        board_id: boardId,
        title: 'Backend endpoint implementation',
        status: 'backlog',
      });
      // Set dependencies
      sqlite.updateCard(cardTarget, { depends_on: [cardPre1, cardPre2] });
    });

    it('retrieves depends_on array properly from getCard and listCards', () => {
      const card = sqlite.getCard(cardTarget);
      expect(card.depends_on).toEqual([cardPre1, cardPre2]);

      const list = sqlite.listCards(boardId);
      const found = list.find((c: any) => c.id === cardTarget);
      expect(found.depends_on).toEqual([cardPre1, cardPre2]);
    });

    it('reports blocked when any prerequisite card is not done', () => {
      const check1 = sqlite.checkCardDependencies(cardTarget);
      expect(check1.blocked).toBe(true);
      expect(check1.blockingCards).toHaveLength(2);

      // Transition one dependency to done
      sqlite.updateCard(cardPre1, { status: 'done' });
      const check2 = sqlite.checkCardDependencies(cardTarget);
      expect(check2.blocked).toBe(true);
      expect(check2.blockingCards).toHaveLength(1);
      expect(check2.blockingCards[0].id).toBe(cardPre2);
    });

    it('blocks dispatch via API with 409 Conflict if dependencies are unmet', async () => {
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardTarget}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error).toContain('卡片依赖未达成');
      expect(data.blockingCards).toHaveLength(1);
    });

    it('allows dispatch once all prerequisite cards are done', async () => {
      // Mark second card as done
      sqlite.updateCard(cardPre2, { status: 'done' });

      const check = sqlite.checkCardDependencies(cardTarget);
      expect(check.blocked).toBe(false);
      expect(check.blockingCards).toHaveLength(0);

      // Now dispatch succeeds
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardTarget}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.runId).toBeDefined();
      expect(typeof data.runId).toBe('string');
    });

    it('GET /:boardId/cards/:id/dependencies returns dependency status', async () => {
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardTarget}/dependencies`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.blocked).toBe(false);
      expect(data.blockingCards).toEqual([]);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // B3: Resume Interrupted / Failed Card
  // ──────────────────────────────────────────────────────────────────────────
  describe('B3: Card Resume from Breakpoint', () => {
    let boardId: string;
    let cardId: string;

    beforeAll(() => {
      boardId = sqlite.createBoard({ title: 'Resume Board', agent_type: 'claude-developer' });
      cardId = sqlite.createCard({
        board_id: boardId,
        title: 'Interrupted task',
        agent_status: 'interrupted',
      });
    });

    it('rejects resume if card is currently running', async () => {
      sqlite.updateCardAgent(cardId, { agent_status: 'running' });
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/resume`, {
        method: 'POST',
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('already running');
    });

    it('blocks resume with 409 if dependencies are unmet', async () => {
      const blockerId = sqlite.createCard({ board_id: boardId, title: 'Blocker card', status: 'in_progress' });
      sqlite.updateCard(cardId, { depends_on: [blockerId] });
      sqlite.updateCardAgent(cardId, { agent_status: 'failed' });

      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/resume`, {
        method: 'POST',
      });
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error).toContain('卡片依赖未达成');

      // Clear dependency
      sqlite.updateCard(cardId, { depends_on: [] });
    });

    it('successfully resumes execution for interrupted card', async () => {
      sqlite.updateCardAgent(cardId, { agent_status: 'interrupted' });
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/${cardId}/resume`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.resumed).toBe(true);
      expect(typeof data.runId).toBe('string');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // D2: Inbound Webhook (GitHub / CI Alert / Generic)
  // ──────────────────────────────────────────────────────────────────────────
  describe('D2: Inbound Webhook for Automated Card Creation', () => {
    let boardId: string;

    beforeAll(() => {
      boardId = sqlite.createBoard({ title: 'Webhook Board', agent_type: 'claude-developer' });
    });

    it('creates a card from GitHub Issues webhook payload', async () => {
      const payload = {
        action: 'opened',
        issue: {
          number: 142,
          title: 'Bug: Memory leak in event bus subscriber',
          body: 'Detailed stack trace here...',
          html_url: 'https://github.com/org/repo/issues/142',
          labels: [{ name: 'bug' }, { name: 'p0' }],
        },
      };

      const res = await fetch(`${baseUrl}/api/boards/${boardId}/inbound-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-github-event': 'issues',
        },
        body: JSON.stringify(payload),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.card).toBeDefined();
      expect(data.card.title).toBe('Bug: Memory leak in event bus subscriber');
      expect(data.card.description).toBe('Detailed stack trace here...');
      expect(data.card.source).toBe('github');
      expect(data.card.external_ref).toBe('142');
      expect(data.card.external_url).toBe('https://github.com/org/repo/issues/142');
      expect(data.card.tags).toEqual(['github', 'bug', 'p0']);
      expect(data.card.status).toBe('backlog');
    });

    it('creates a card from CI/Monitoring alert webhook', async () => {
      const payload = {
        alert: 'Production 502 Spikes Detected',
        message: 'Nginx gateway reports error rate > 5% in past 5m',
        url: 'https://grafana.internal/dashboard/123',
      };

      const res = await fetch(`${baseUrl}/api/boards/${boardId}/inbound-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.card.title).toBe('Production 502 Spikes Detected');
      expect(data.card.source).toBe('ci-alert');
      expect(data.card.tags).toEqual(['alert', 'ci']);
      expect(data.card.external_url).toBe('https://grafana.internal/dashboard/123');
    });

    it('creates a card from Generic Webhook payload', async () => {
      const payload = {
        title: 'Customer feedback on search latency',
        description: 'Customer A reported slow responses',
        source: 'zendesk',
        tags: ['support', 'customer-a'],
      };

      const res = await fetch(`${baseUrl}/api/boards/${boardId}/inbound-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.card.title).toBe('Customer feedback on search latency');
      expect(data.card.source).toBe('zendesk');
      expect(data.card.tags).toEqual(['support', 'customer-a']);
    });

    it('rejects payload with missing title', async () => {
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/inbound-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: 'No title provided' }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('title');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // C3: Bulk Card Operations (bulkUpdateCardsAction & API)
  // ──────────────────────────────────────────────────────────────────────────
  describe('C3: Bulk Card Operations', () => {
    let boardId: string;
    let sprintId: string;
    let card1: string;
    let card2: string;
    let card3: string;

    beforeAll(() => {
      boardId = sqlite.createBoard({ title: 'Bulk Ops Board', agent_type: 'claude-developer' });
      sprintId = sqlite.createSprint({ board_id: boardId, title: 'Sprint 10' });
      card1 = sqlite.createCard({ board_id: boardId, title: 'Card 1', status: 'backlog' });
      card2 = sqlite.createCard({ board_id: boardId, title: 'Card 2', status: 'backlog' });
      card3 = sqlite.createCard({ board_id: boardId, title: 'Card 3', status: 'backlog' });
    });

    it('batch moves status to in_progress via API', async () => {
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: [card1, card2],
          action: 'move_status',
          status: 'in_progress',
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.affected).toBe(2);

      expect(sqlite.getCard(card1).status).toBe('in_progress');
      expect(sqlite.getCard(card2).status).toBe('in_progress');
      expect(sqlite.getCard(card3).status).toBe('backlog');
    });

    it('batch assigns cards to a sprint', async () => {
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: [card1, card2, card3],
          action: 'move_sprint',
          sprintId,
        }),
      });

      expect(res.status).toBe(200);
      expect(sqlite.getCard(card1).sprint_id).toBe(sprintId);
      expect(sqlite.getCard(card2).sprint_id).toBe(sprintId);
      expect(sqlite.getCard(card3).sprint_id).toBe(sprintId);
    });

    it('batch archives and unarchives cards', async () => {
      // Archive
      const res1 = await fetch(`${baseUrl}/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: [card1, card2],
          action: 'archive',
        }),
      });
      expect(res1.status).toBe(200);
      expect(sqlite.getCard(card1).archived_at).toBeTruthy();
      expect(sqlite.getCard(card2).archived_at).toBeTruthy();

      // Unarchive
      const res2 = await fetch(`${baseUrl}/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: [card1, card2],
          action: 'unarchive',
        }),
      });
      expect(res2.status).toBe(200);
      expect(sqlite.getCard(card1).archived_at).toBeNull();
      expect(sqlite.getCard(card2).archived_at).toBeNull();
    });

    it('batch trashes and permanently deletes cards', async () => {
      // Trash
      const resTrash = await fetch(`${baseUrl}/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: [card3],
          action: 'trash',
        }),
      });
      expect(resTrash.status).toBe(200);
      expect(sqlite.getCard(card3).deleted_at).toBeTruthy();

      // Delete
      const resDel = await fetch(`${baseUrl}/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: [card3],
          action: 'delete',
        }),
      });
      expect(resDel.status).toBe(200);
      expect(sqlite.getCard(card3)).toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // C2: Board Metrics & Cycle Time
  // ──────────────────────────────────────────────────────────────────────────
  describe('C2: Board Metrics & Delivery Efficiency', () => {
    let boardId: string;

    beforeAll(() => {
      boardId = sqlite.createBoard({ title: 'Metrics Board', agent_type: 'claude-developer' });

      // Card 1: Completed with a 2-hour simulated difference
      const cardDone1 = sqlite.createCard({ board_id: boardId, title: 'Feature 1', status: 'done' });
      const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
      sqlite.initDb().prepare('UPDATE cards SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(twoHoursAgo, new Date().toISOString(), cardDone1);

      // Card 2: Completed with a 4-hour simulated difference
      const cardDone2 = sqlite.createCard({ board_id: boardId, title: 'Feature 2', status: 'done' });
      const fourHoursAgo = new Date(Date.now() - 4 * 3600000).toISOString();
      sqlite.initDb().prepare('UPDATE cards SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(fourHoursAgo, new Date().toISOString(), cardDone2);

      // Card 3: Blocked card
      const prereq = sqlite.createCard({ board_id: boardId, title: 'Unfinished Dep', status: 'in_progress' });
      const blockedCard = sqlite.createCard({ board_id: boardId, title: 'Blocked Feature', status: 'backlog' });
      sqlite.updateCard(blockedCard, { depends_on: [prereq] });

      // Add acceptance history
      sqlite.recordAcceptanceHistory({
        cardId: cardDone1,
        runId: 'r1',
        passed: true,
        summary: 'Pass',
      });
      sqlite.recordAcceptanceHistory({
        cardId: cardDone2,
        runId: 'r2',
        passed: false,
        summary: 'Fail',
      });
    });

    it('calculates average cycle time, throughput, blocked cards, and acceptance rate', async () => {
      const res = await fetch(`${baseUrl}/api/boards/${boardId}/stats`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.stats).toBeDefined();
      expect(data.stats.metrics).toBeDefined();

      const { metrics } = data.stats;
      // Average of 2h and 4h is ~3.0h
      expect(metrics.avgCycleTimeHours).toBeGreaterThanOrEqual(2.5);
      expect(metrics.avgCycleTimeHours).toBeLessThanOrEqual(3.5);

      // 2 completed in last 7 days
      expect(metrics.throughputPast7Days).toBe(2);
      expect(metrics.totalCompleted).toBe(2);

      // 1 blocked card
      expect(metrics.blockedCardsCount).toBe(1);

      // 1 pass out of 2 = 50%
      expect(metrics.acceptancePassRate).toBe(50);
    });
  });
});
