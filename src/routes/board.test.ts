import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';

const TEST_DB = 'data-board-api-test.db';

let server: http.Server;
let baseUrl: string;
let sqlite: any;

async function startServer() {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  process.env.DB_PATH = TEST_DB;
  vi.resetModules();

  sqlite = await import('../db/sqlite');
  sqlite.initDb();

  const boardRoutesMod = await import('./board');
  const app = express();
  app.use(express.json());
  app.use('/api/boards', boardRoutesMod.default);

  return new Promise<string>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as any;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

describe('Board API', () => {
  beforeAll(async () => {
    baseUrl = await startServer();
  });

  afterAll(async () => {
    await new Promise(r => server.close(r));
    if (sqlite?.db) sqlite.db.close();
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    delete process.env.DB_PATH;
    vi.resetModules();
  });

  // ─── Boards ──────────────────────────────────────────────────────────────

  it('POST /api/boards — creates a board', async () => {
    const res = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sprint Board', agent_type: 'claude-developer', description: 'Desc' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.board).toBeDefined();
    expect(data.board.title).toBe('Sprint Board');
    expect(data.board.agent_type).toBe('claude-developer');
    expect(data.board.id).toMatch(/^board_/);
  });

  it('GET /api/boards — lists boards', async () => {
    const res = await fetch(`${baseUrl}/api/boards`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data.boards)).toBe(true);
    expect(data.boards.length).toBeGreaterThanOrEqual(1);
  });

  it('PATCH /api/boards/:id — updates a board', async () => {
    // Get the board id from the list
    const listRes = await fetch(`${baseUrl}/api/boards`);
    const listData = await listRes.json();
    const boardId = listData.boards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Updated Title' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.board.title).toBe('Updated Title');
  });

  it('POST /api/boards/reorder — reorders boards', async () => {
    // Create a second board
    await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Board 2', agent_type: 'story' }),
    });

    const listRes = await fetch(`${baseUrl}/api/boards`);
    const listData = await listRes.json();
    const ids = listData.boards.map((b: any) => b.id).reverse();

    const res = await fetch(`${baseUrl}/api/boards/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);

    // Verify order changed
    const afterRes = await fetch(`${baseUrl}/api/boards`);
    const afterData = await afterRes.json();
    expect(afterData.boards[0].id).toBe(ids[0]);
  });

  it('DELETE /api/boards/:id — deletes a board', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards`);
    const listData = await listRes.json();
    const boardId = listData.boards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${boardId}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
  });

  it('POST /api/boards — rejects invalid agent_type', async () => {
    const res = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bad', agent_type: 'invalid-type' }),
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('agent_type');
  });

  // ─── Cards ───────────────────────────────────────────────────────────────

  let testBoardId: string;

  it('sets up a board for card tests', async () => {
    const res = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Card Test Board', agent_type: 'task-automation' }),
    });
    const data = await res.json();
    testBoardId = data.board.id;
  });

  it('POST /api/boards/:boardId/cards — creates a card', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Card 1', description: 'Card desc' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.card).toBeDefined();
    expect(data.card.title).toBe('Card 1');
    expect(data.card.id).toMatch(/^card_/);
  });

  it('GET /api/boards/:boardId/cards — lists cards', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data.cards)).toBe(true);
    expect(data.cards.length).toBeGreaterThanOrEqual(1);
  });

  it('PATCH /api/boards/:boardId/cards/:id — updates a card', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listData = await listRes.json();
    const cardId = listData.cards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Updated Card', status: 'in_progress' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.card.title).toBe('Updated Card');
    expect(data.card.status).toBe('in_progress');
  });

  it('POST /api/boards/:boardId/cards/bulk-update-layout — bulk updates layout', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listData = await listRes.json();
    const cardId = listData.cards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/bulk-update-layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ id: cardId, grid_x: 5, grid_y: 10, grid_w: 6, grid_h: 3 }] }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);

    // Verify layout changed
    const afterRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const afterData = await afterRes.json();
    const card = afterData.cards.find((c: any) => c.id === cardId);
    expect(card.grid_x).toBe(5);
    expect(card.grid_y).toBe(10);
    expect(card.grid_w).toBe(6);
    expect(card.grid_h).toBe(3);
  });

  it('DELETE /api/boards/:boardId/cards/:id — deletes a card', async () => {
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listData = await listRes.json();
    const cardId = listData.cards[0].id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
  });

  // ─── External Sync & Writeback Endpoints ─────────────────────────────────

  it('POST /api/boards/:boardId/sources/sync-all — syncs sources', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/sources/sync-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.totalSources).toBeDefined();
    expect(Array.isArray(data.errors)).toBe(true);
  });

  it('GET /api/boards/:boardId/cards/:id/delivery-report — returns structured report', async () => {
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Feature Test Report' }),
    });
    const cardData = await cardRes.json();
    const cardId = cardData.card.id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}/delivery-report`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.report).toContain('研发交付结项报告');
    expect(data.report).toContain('Feature Test Report');
  });

  it('POST /api/boards/:boardId/cards/:id/writeback-checklist — handles non-external card gracefully', async () => {
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Local Only Card' }),
    });
    const cardData = await cardRes.json();
    const cardId = cardData.card.id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}/writeback-checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(false);
    expect(data.message).toContain('未关联外部任务数据源');
  });

  it('GET /api/boards/:boardId/cards/:id/git-diff — returns diff payload', async () => {
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Diff Card' }),
    });
    const cardData = await cardRes.json();
    const cardId = cardData.card.id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}/git-diff`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(typeof data.diff).toBe('string');
    expect(typeof data.branch).toBe('string');
  });

  it('GET & POST /api/boards/:boardId/cards/:id/git-branch — inspects and generates branch', async () => {
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Branch Card' }),
    });
    const cardData = await cardRes.json();
    const cardId = cardData.card.id;

    const getRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}/git-branch`);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json();
    expect(getData.ok).toBe(true);
    expect(typeof getData.currentBranch).toBe('string');
  });

  it('POST /api/boards/:boardId/cards/:id/git-commit — validates message requirement', async () => {
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Commit Test Card' }),
    });
    const cardData = await cardRes.json();
    const cardId = cardData.card.id;

    // Missing message -> 400
    const errRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}/git-commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '' }),
    });
    expect(errRes.status).toBe(400);
    const errData = await errRes.json();
    expect(errData.error).toContain('Commit message 不能为空');
  });

  it('POST /api/boards/:boardId/cards/:id/open-editor — handles open request', async () => {
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Open Editor Card' }),
    });
    const cardData = await cardRes.json();
    const cardId = cardData.card.id;

    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardId}/open-editor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ editor: 'vscode' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.editor).toBe('vscode');
    expect(typeof data.message).toBe('string');
  });

  it('POST & PATCH /api/boards/:boardId/cards — persists due_date correctly', async () => {
    const isoDate = '2026-10-25T12:00:00.000Z';
    const cardRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Due Date Card', due_date: isoDate }),
    });
    expect(cardRes.status).toBe(201);
    const cardData = await cardRes.json();
    expect(cardData.card.due_date).toBe(isoDate);

    // Update due_date
    const newDate = '2026-10-28T18:00:00.000Z';
    const patchRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardData.card.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ due_date: newDate }),
    });
    expect(patchRes.status).toBe(200);
    const patchData = await patchRes.json();
    expect(patchData.card.due_date).toBe(newDate);

    // Clear due_date
    const clearRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${cardData.card.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ due_date: null }),
    });
    expect(clearRes.status).toBe(200);
    const clearData = await clearRes.json();
    expect(clearData.card.due_date).toBeNull();
  });

  // ─── Project Repo & Code Inspection ───────────────────────────────────────

  it('GET /api/boards/:boardId/repo — returns project repository information and documents', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/repo`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.repo).toBeDefined();
    expect(data.repo.exists).toBe(true);
    expect(typeof data.repo.workingDir).toBe('string');
    expect(Array.isArray(data.repo.documents)).toBe(true);
  });

  it('GET /api/boards/:boardId/repo/tree — returns file tree of the project', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/repo/tree`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(Array.isArray(data.tree)).toBe(true);
    expect(data.tree.some((n: any) => n.name === 'package.json')).toBe(true);
  });

  it('GET /api/boards/:boardId/repo/file — safely reads file and rejects path traversal', async () => {
    // Read package.json safely
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/repo/file?path=package.json`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.content).toContain('dual-agent-orchestrator');

    // Attempt path traversal
    const traversalRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/repo/file?path=../../etc/passwd`);
    expect([403, 404]).toContain(traversalRes.status);
  });

  it('POST /api/boards/:boardId/repo/git-cmd — executes git commands safely', async () => {
    const res = await fetch(`${baseUrl}/api/boards/${testBoardId}/repo/git-cmd`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'git status' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.code).toBe(0);
    expect(typeof data.stdout).toBe('string');

    // Reject command with shell injection characters
    const injectRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/repo/git-cmd`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'status && echo evil' }),
    });
    expect(injectRes.status).toBe(200);
    const injectData = await injectRes.json();
    expect(injectData.success).toBe(false);
    expect(injectData.stderr).toContain('安全');
  });

  // ─── Dev Server & Process Management ──────────────────────────────────────

  it('GET & POST /api/boards/:boardId/dev-server — manages dev server lifecycle', async () => {
    // 1. Get initial status & detected scripts
    const getRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/dev-server`);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json();
    expect(getData.ok).toBe(true);
    expect(getData.status.status).toBe('stopped');
    expect(Array.isArray(getData.scripts)).toBe(true);

    // 2. Start a test command
    const startRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/dev-server/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'node -e "console.log(\'Server port 9090\'); setInterval(()=>{}, 500);"' }),
    });
    expect(startRes.status).toBe(200);
    const startData = await startRes.json();
    expect(startData.ok).toBe(true);
    expect(['starting', 'running']).toContain(startData.status.status);

    // 3. Check logs
    const logsRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/dev-server/logs`);
    expect(logsRes.status).toBe(200);
    const logsData = await logsRes.json();
    expect(logsData.ok).toBe(true);
    expect(Array.isArray(logsData.logs)).toBe(true);

    // 4. Stop dev server
    const stopRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/dev-server/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(stopRes.status).toBe(200);
    const stopData = await stopRes.json();
    expect(stopData.ok).toBe(true);
    expect(stopData.status.status).toBe('stopped');
  });

  // ─── AI Code Review Gate ──────────────────────────────────────────────────

  it('POST & GET /api/boards/:boardId/cards/:cardId/code-review — performs code review', async () => {
    const listCardsRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listCardsData = await listCardsRes.json();
    const targetCard = listCardsData.cards[0];
    expect(targetCard).toBeDefined();

    // Trigger code review
    const reviewRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/code-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diffOverride: 'diff --git a/test.ts b/test.ts\n+console.log("hello");' }),
    });
    expect(reviewRes.status).toBe(200);
    const reviewData = await reviewRes.json();
    expect(reviewData.ok).toBe(true);
    expect(reviewData.report).toBeDefined();
    expect(typeof reviewData.report.score).toBe('number');

    // Retrieve cached review
    const getReviewRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/code-review`);
    expect(getReviewRes.status).toBe(200);
    const getReviewData = await getReviewRes.json();
    expect(getReviewData.ok).toBe(true);
    expect(getReviewData.report.id).toBe(reviewData.report.id);
  });

  // ─── P1 Feature Routes (PR, Lark Broadcast, Worktrees) ───────────────────

  it('POST /api/boards/:boardId/cards/:cardId/generate-pr — generates PR markdown and details', async () => {
    const listCardsRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listCardsData = await listCardsRes.json();
    const targetCard = listCardsData.cards[0];

    const prRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/generate-pr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseBranch: 'main' }),
    });
    expect(prRes.status).toBe(200);
    const prData = await prRes.json();
    expect(prData.ok).toBe(true);
    expect(prData.prTitle).toContain(targetCard.title);
    expect(prData.prBody).toContain('## 🎯 需求背景与目标');
    expect(prData.baseBranch).toBe('main');
  });

  it('POST /api/boards/:boardId/cards/:cardId/broadcast-lark — handles broadcast request', async () => {
    const listCardsRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listCardsData = await listCardsRes.json();
    const targetCard = listCardsData.cards[0];

    const broadcastRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/broadcast-lark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        webhookUrl: 'https://open.feishu.cn/mock-hook',
        summary: '功能研发完毕，待走评审流程',
      }),
    });
    expect(broadcastRes.status).toBe(200);
    const broadcastData = await broadcastRes.json();
    // In test environment, network call might fail to connect to mock-hook, but API gracefully returns success=false or true without throwing 500
    expect(typeof broadcastData.success).toBe('boolean');
    expect(typeof broadcastData.message).toBe('string');
  });

  it('GET & POST & DELETE /api/boards/:boardId/cards/:cardId/worktree — worktree management', async () => {
    const listCardsRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listCardsData = await listCardsRes.json();
    const targetCard = listCardsData.cards[0];

    // List worktrees
    const listWtRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/worktrees`);
    expect(listWtRes.status).toBe(200);
    const listWtData = await listWtRes.json();
    expect(listWtData.ok).toBe(true);
    expect(Array.isArray(listWtData.worktrees)).toBe(true);

    // Create / ensure worktree
    const createWtRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/worktree`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branchName: `feat/test-wt-${Date.now()}` }),
    });
    expect(createWtRes.status).toBe(200);
    const createWtData = await createWtRes.json();
    expect(createWtData.worktreePath).toBeDefined();

    // Clean up worktree
    const delWtRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/worktree`, {
      method: 'DELETE',
    });
    expect(delWtRes.status).toBe(200);
    const delWtData = await delWtRes.json();
    expect(delWtData.ok).toBe(true);
  });

  it('GET & POST & DELETE /api/boards/:boardId/cards/:cardId/comments — manages comments and discussion', async () => {
    const listCardsRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards`);
    const listCardsData = await listCardsRes.json();
    const targetCard = listCardsData.cards[0];

    // Post comment
    const postRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        author: '研发负责人',
        content: '已完成单元测试编写与代码自查',
      }),
    });
    expect(postRes.status).toBe(200);
    const postData = await postRes.json();
    expect(postData.ok).toBe(true);
    expect(postData.comment.content).toBe('已完成单元测试编写与代码自查');

    // List comments
    const getRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/comments`);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json();
    expect(getData.ok).toBe(true);
    expect(getData.comments.some((c: any) => c.id === postData.comment.id)).toBe(true);

    // Delete comment
    const delRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/cards/${targetCard.id}/comments/${postData.comment.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
  });

  it('POST & GET /api/boards/:boardId/release-approval — handles release approval flow', async () => {
    const approvalRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/release-approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 'v2.0.0',
        title: 'Q4 核心特性发布',
        description: '全链路研发看板升级上线',
        applicant: '测试工程师',
      }),
    });
    expect(approvalRes.status).toBe(200);
    const approvalData = await approvalRes.json();
    expect(approvalData.ok).toBe(true);
    expect(approvalData.version).toBe('v2.0.0');
    expect(approvalData.status).toBe('submitted');

    // List approvals
    const listRes = await fetch(`${baseUrl}/api/boards/${testBoardId}/release-approvals`);
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.ok).toBe(true);
    expect(listData.approvals.some((a: any) => a.version === 'v2.0.0')).toBe(true);
  });
});


