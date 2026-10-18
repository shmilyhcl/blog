import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

// ─── Shared mock state ──────────────────────────────────────────────────────
const execState = vi.hoisted(() => ({
  lastCommand: '',
  respond: { code: 0, stdout: '[]', stderr: '' },
}));

vi.mock('child_process', () => ({
  exec: (_cmd: string, _opts: any, cb: Function) => {
    execState.lastCommand = _cmd;
    setTimeout(() => cb(
      execState.respond.code === 0 ? null : Object.assign(new Error('cmd failed'), { code: execState.respond.code }),
      execState.respond.stdout,
      execState.respond.stderr,
    ), 0);
    return { pid: 12345, kill: () => {} };
  },
  execSync: vi.fn(),
}));

let taskSources: typeof import('./taskSources');
let sqlite: any;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-sources-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.db');
  vi.resetModules();
  sqlite = await import('../db/sqlite');
  sqlite.initDb();
  taskSources = await import('./taskSources');
});

afterAll(() => {
  try { sqlite?.db?.close?.(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
  vi.resetModules();
});

beforeEach(() => {
  sqlite.db.exec('DELETE FROM cards; DELETE FROM boards; DELETE FROM task_sources; DELETE FROM projects; DELETE FROM runs;');
  execState.respond = { code: 0, stdout: '[]', stderr: '' };
  execState.lastCommand = '';
});

function seedBoard(): string {
  return sqlite.createBoard({ title: 'B', agent_type: 'claude-developer' });
}

describe('CLI task-source connector', () => {
  it('imports tasks from fetchCommand JSON output and dedupes on re-sync', async () => {
    const boardId = seedBoard();
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([
        { ref: 'T-1', title: '修复登录超时', description: 'token 过期', url: 'https://tasks/T-1' },
        { ref: 'T-2', title: '优化首页加载' },
      ]),
      stderr: '',
    };
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli',
      config: { fetchCommand: 'feishu-cli task list --json' },
    });

    const first = await taskSources.syncTaskSource(sourceId);
    expect(first.imported).toBe(2);
    expect(first.skipped).toBe(0);

    const cards = sqlite.listCards(boardId);
    expect(cards).toHaveLength(2);
    expect(cards[0].external_ref).toContain(':T-');
    expect(cards.map((c: any) => c.title)).toContain('修复登录超时');

    // Second sync: everything deduped by external_ref.
    const second = await taskSources.syncTaskSource(sourceId);
    expect(second.imported).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.skipped).toBe(2);
  });

  it('propagates title/description changes onto already-imported cards', async () => {
    const boardId = seedBoard();
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([{ ref: 'T-1', title: '修复登录超时', description: 'token 过期问题' }]),
      stderr: '',
    };
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli',
      config: { fetchCommand: 'feishu-cli task list --json' },
    });
    await taskSources.syncTaskSource(sourceId);

    // Source-side change: new title + description for the same ref.
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([{ ref: 'T-1', title: '修复登录超时（改）', description: 'token 刷新逻辑重写' }]),
      stderr: '',
    };
    const second = await taskSources.syncTaskSource(sourceId);
    expect(second.imported).toBe(0);
    expect(second.updated).toBe(1);

    const cards = sqlite.listCards(boardId);
    expect(cards).toHaveLength(1);
    expect(cards[0].title).toBe('修复登录超时（改）');
    expect(cards[0].description).toBe('token 刷新逻辑重写');
  });

  it('pushes completion updates through the update command template', async () => {
    const boardId = seedBoard();
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli',
      config: {
        fetchCommand: 'echo []',
        updateCommandTemplate: 'feishu-cli task update {ref} --status {status} --note "{summary}"',
      },
    });
    const source = sqlite.getTaskSource(sourceId);
    const ok = await taskSources.pushCardUpdateToSource({
      source: sourceId, external_ref: `${sourceId}:T-9`,
      status: 'done', agent_summary: '全部验收通过',
    });
    expect(ok).toBe(true);
    expect(execState.lastCommand).toContain(`update ${sourceId}:T-9`);
    expect(execState.lastCommand).toContain('--status completed');
  });

  it('records sync errors from a failing fetchCommand', async () => {
    const boardId = seedBoard();
    execState.respond = { code: 1, stdout: '', stderr: 'auth expired' };
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli',
      config: { fetchCommand: 'feishu-cli task list' },
    });
    const result = await taskSources.syncTaskSource(sourceId);
    expect(result.imported).toBe(0);
    expect(result.error).toContain('auth expired');
    const source = sqlite.getTaskSource(sourceId);
    expect(source.last_sync_status).toContain('error');
  });
});

describe('external status backflow', () => {
  it('archives the local card when the external task closes', async () => {
    const boardId = seedBoard();
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([{ ref: 'T-1', title: '修复登录超时' }]),
      stderr: '',
    };
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli', config: { fetchCommand: 'x' },
    });
    await taskSources.syncTaskSource(sourceId);

    // Upstream closes the task.
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([{ ref: 'T-1', title: '修复登录超时', status: 'closed' }]),
      stderr: '',
    };
    await taskSources.syncTaskSource(sourceId);
    const card = sqlite.listCards(boardId)[0];
    expect(card.status).toBe('done');
  });

  it('reopens a done local card when the external task reopens', async () => {
    const boardId = seedBoard();
    // Import directly as done (terminal on arrival).
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([{ ref: 'T-2', title: '优化加载', status: 'done' }]),
      stderr: '',
    };
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli', config: { fetchCommand: 'x' },
    });
    await taskSources.syncTaskSource(sourceId);
    expect(sqlite.listCards(boardId)[0].status).toBe('done');

    // Upstream reopens it.
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([{ ref: 'T-2', title: '优化加载', status: 'in_progress' }]),
      stderr: '',
    };
    await taskSources.syncTaskSource(sourceId);
    const card = sqlite.listCards(boardId)[0];
    expect(card.status).toBe('todo');
  });
});

describe('sync failure backoff', () => {
  it('defers a failing auto-import source beyond its base interval', async () => {
    const boardId = seedBoard();
    execState.respond = { code: 1, stdout: '', stderr: 'boom' };
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'flaky', type: 'cli',
      config: { fetchCommand: 'flaky-cmd' }, auto_import: true, poll_interval_sec: 60,
    });

    const r1 = await taskSources.syncTaskSource(sourceId);
    expect(r1.error).toBeTruthy();
    taskSources.pollDueSources();
    await new Promise(r => setTimeout(r, 50)); // failure counted async

    // Base interval (60s) has NOT elapsed, and the backoff doubled it anyway —
    // the source must not be due right after a failure.
    const due = taskSources.getDueSources();
    expect(due.map((x: any) => x.id)).not.toContain(sourceId);
    expect(taskSources.getSyncFailureCount(sourceId)).toBe(1);
  });
});

describe('local task-source connector (project memory → tasks)', () => {
  it('seeds one candidate card per remembered project', async () => {
    const boardId = seedBoard();
    sqlite.upsertProjectMemory('/tmp/proj-a', { projectName: 'Alpha', techStack: 'React', progress: '完成了登录' });
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'local-memory', type: 'local', config: {},
    });

    const result = await taskSources.syncTaskSource(sourceId);
    expect(result.imported).toBe(1);

    const cards = sqlite.listCards(boardId);
    expect(cards[0].title).toContain('Alpha');
    expect(cards[0].description).toContain('React');
    expect(cards[0].description).toContain('完成了登录');
  });
});

describe('poll scheduling', () => {
  it('only returns active auto-import sources whose interval elapsed', () => {
    const boardId = seedBoard();
    const dueId = sqlite.createTaskSource({
      board_id: boardId, name: 'due', type: 'local', config: {}, auto_import: true, poll_interval_sec: 300,
    });
    sqlite.createTaskSource({ board_id: boardId, name: 'manual', type: 'local', config: {} });
    const notYetId = sqlite.createTaskSource({
      board_id: boardId, name: 'recent', type: 'local', config: {}, auto_import: true, poll_interval_sec: 3000,
    });
    sqlite.markTaskSourceSynced(notYetId, 'ok');

    const due = taskSources.getDueSources();
    expect(due.map((s: any) => s.id)).toEqual([dueId]);
  });
});

describe('pushChecklistToSource and syncAllBoardSources', () => {
  it('pushes checklist and acceptance criteria to external source', async () => {
    const boardId = seedBoard();
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli',
      config: {
        fetchCommand: 'echo []',
        updateCommandTemplate: 'feishu-cli task update {ref} --note "{summary}"',
      },
    });

    const cardId = sqlite.createCard({
      board_id: boardId,
      title: '实现登录功能',
      source: sourceId,
      external_ref: `${sourceId}:task-88`,
      acceptance: ['支持邮箱验证码', '密码加盐哈希'],
    });

    sqlite.createChecklistItem({ card_id: cardId, title: '设计数据库结构', done: 1, sort_index: 0 });
    sqlite.createChecklistItem({ card_id: cardId, title: '编写验证码发送逻辑', done: 0, sort_index: 1 });

    const res = await taskSources.pushChecklistToSource(cardId);
    expect(res.ok).toBe(true);
    expect(execState.lastCommand).toContain('task update');
    expect(execState.lastCommand).toContain('开发事项已拆解');
    expect(execState.lastCommand).toContain('设计数据库结构');
    expect(execState.lastCommand).toContain('支持邮箱验证码');
  });

  it('syncs all active sources for a board', async () => {
    const boardId = seedBoard();
    sqlite.createTaskSource({
      board_id: boardId, name: 'source-1', type: 'local', config: {}, active: true,
    });
    sqlite.createTaskSource({
      board_id: boardId, name: 'source-2', type: 'local', config: {}, active: true,
    });
    const inactiveId = sqlite.createTaskSource({
      board_id: boardId, name: 'source-inactive', type: 'local', config: {},
    });
    sqlite.updateTaskSource(inactiveId, { active: false });

    const res = await taskSources.syncAllBoardSources(boardId);
    expect(res.totalSources).toBe(2);
    expect(res.errors).toEqual([]);
  });

  it('imports and updates task due_date correctly across various formats', async () => {
    const boardId = seedBoard();
    const sourceId = sqlite.createTaskSource({
      board_id: boardId, name: 'feishu', type: 'cli',
      config: { fetchCommand: 'echo []' },
    });

    // 13-digit millisecond timestamp: 1761480000000
    // 10-digit second timestamp: 1761480000
    // ISO string
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([
        { ref: 'T-MS', title: '毫秒时间戳任务', due_time: '1761480000000' },
        { ref: 'T-SEC', title: '秒级时间戳任务', deadline: 1761480000 },
        { ref: 'T-ISO', title: 'ISO字符串任务', due_date: '2026-10-26T14:30:00.000Z' },
        { ref: 'T-OBJ', title: '对象嵌套时间戳任务', due: { timestamp: '1761480000000' } },
      ]),
      stderr: '',
    };

    const first = await taskSources.syncTaskSource(sourceId);
    expect(first.imported).toBe(4);

    const cards = sqlite.listCards(boardId);
    const msCard = cards.find((c: any) => c.title === '毫秒时间戳任务');
    const secCard = cards.find((c: any) => c.title === '秒级时间戳任务');
    const isoCard = cards.find((c: any) => c.title === 'ISO字符串任务');
    const objCard = cards.find((c: any) => c.title === '对象嵌套时间戳任务');

    expect(msCard?.due_date).toBe(new Date(1761480000000).toISOString());
    expect(secCard?.due_date).toBe(new Date(1761480000000).toISOString());
    expect(isoCard?.due_date).toBe('2026-10-26T14:30:00.000Z');
    expect(objCard?.due_date).toBe(new Date(1761480000000).toISOString());

    // Update due_date on subsequent sync
    execState.respond = {
      code: 0,
      stdout: JSON.stringify([
        { ref: 'T-ISO', title: 'ISO字符串任务 (已延期)', due_date: '2026-11-01T00:00:00.000Z' },
      ]),
      stderr: '',
    };

    const second = await taskSources.syncTaskSource(sourceId);
    expect(second.updated).toBe(1);

    const updatedCard = sqlite.getCard(isoCard.id);
    expect(updatedCard.title).toContain('已延期');
    expect(updatedCard.due_date).toBe('2026-11-01T00:00:00.000Z');
  });
});


