import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initDb, createBoard } from '../db/sqlite';
import {
  ensureProjectKnowledgeBase,
  hasDeepProjectAnalysis,
  runDeepProjectAnalysis,
  buildProjectKnowledgeBundleMarkdown,
} from './projectKnowledgeService';

describe('projectKnowledgeService lifecycle', () => {
  let workDir: string;
  let boardId: string;

  beforeEach(() => {
    process.env.DB_PATH = ':memory:';
    initDb();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkb-lifecycle-'));
    fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.0.0', dependencies: { express: '^5.0.0' } }));
    boardId = createBoard({ title: 'DemoProject', agent_type: 'claude', working_dir: workDir });
  });

  it('runs deep analysis on first change, preserves deep docs on subsequent static sync, and exports full bundle', async () => {
    expect(hasDeepProjectAnalysis(workDir)).toBe(false);

    const res = await runDeepProjectAnalysis(boardId, {
      workingDir: workDir,
      llmFn: async () => [
        '===ARCHITECTURE===',
        '1. 采用 Express + SQLite 分层架构，路由层负责参数校验与鉴权，服务层负责业务逻辑与数据库持久化，并统一输出结构化响应。',
        '===WORKFLOWS===',
        '1. 请求经路由校验后进入 service 层，执行完成后记录日志并触发验收与归档。',
      ].join('\n'),
    });

    expect(res.ok).toBe(true);
    expect(hasDeepProjectAnalysis(workDir)).toBe(true);

    // Calling again without force skips redundant LLM call
    let calledAgain = false;
    const second = await runDeepProjectAnalysis(boardId, {
      workingDir: workDir,
      llmFn: async () => { calledAgain = true; return 'overwrite'; },
    });
    expect(second.skipped).toBe(true);
    expect(calledAgain).toBe(false);

    // Subsequent ensureProjectKnowledgeBase must NOT overwrite deep-analyzed architecture.md
    await ensureProjectKnowledgeBase(boardId, workDir);
    const archAfter = fs.readFileSync(path.join(workDir, '.knowledge', 'architecture.md'), 'utf8');
    expect(archAfter).toContain('采用 Express + SQLite 分层架构');

    // Export bundles everything into one downloadable Markdown handbook
    const bundle = await buildProjectKnowledgeBundleMarkdown(boardId);
    expect(bundle.filename).toContain('DemoProject');
    expect(bundle.markdown).toContain('采用 Express + SQLite 分层架构');
    expect(bundle.markdown).toContain('请求经路由校验后进入 service 层');
    expect(bundle.markdown).toContain('DECISIONS.md');
  });
});
