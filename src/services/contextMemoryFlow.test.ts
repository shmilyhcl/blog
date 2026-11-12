/**
 * Context-memory end-to-end (M-C1/M-C2/M-C5/M-C6c): a completed run settles →
 * judgeAcceptance's same-call memory_notes land as 轮次记忆 comment +
 * DECISIONS/LESSONS ledger files + RAG doc + learned SOP, and a missing
 * task-context.md is auto-generated onto the card branch.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const llmState = vi.hoisted(() => ({
  respond: '{}',
}));

vi.mock('../llm', () => ({
  callUnifiedLlm: vi.fn(async () => llmState.respond),
  extractJsonFromLlm: (raw: string, fallback: any) => {
    try { return JSON.parse(raw); } catch { return fallback; }
  },
  selectModelForTask: () => 'mock',
  getGenAi: vi.fn(),
  safeJsonParse: JSON.parse,
  getFallbackProvider: () => 'mock',
  handleLlmFailure: vi.fn(() => null),
  MAX_LLM_FAILURES_BEFORE_FALLBACK: 3,
  llmFailureCount: new Map(),
}));

let sqlite: any;
let pipeline: typeof import('../integrations/pipeline');
let workDir: string;
let tmpRoot: string;

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxmem-flow-'));
  workDir = path.join(tmpRoot, 'proj');
  fs.mkdirSync(workDir);
  execSync('git init -b main', { cwd: workDir, stdio: 'ignore' });
  execSync('git config user.email t@t.local', { cwd: workDir, stdio: 'ignore' });
  execSync('git config user.name t', { cwd: workDir, stdio: 'ignore' });
  fs.writeFileSync(path.join(workDir, 'app.txt'), 'app\n');
  execSync('git add -A', { cwd: workDir, stdio: 'ignore' });
  execSync('git commit -m init', { cwd: workDir, stdio: 'ignore' });

  process.env.DB_PATH = path.join(tmpRoot, 'flow.db');
  sqlite = await import('../db/sqlite');
  pipeline = await import('../integrations/pipeline');
});

afterAll(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('settle → memory extraction → ledger/RAG/SOP', () => {
  it('persists memory_notes products on settlement', async () => {
    const boardId = sqlite.createBoard({ title: 'MemBoard', agent_type: 'claude', working_dir: workDir });
    const cardId = sqlite.createCard({
      board_id: boardId,
      title: '实现支付对接',
      status: 'in_progress',
      acceptance: ['沙箱支付成功'],
      git_branch: 'feat/mem-flow',
    });
    // Ensure the card branch exists in the repo so the auto task-context lands on it
    execSync('git checkout -b feat/mem-flow', { cwd: workDir, stdio: 'ignore' });
    execSync('git checkout main', { cwd: workDir, stdio: 'ignore' });
    const runId = 'run-mem-1';
    sqlite.createRun({
      id: runId,
      agentType: 'claude-developer',
      targetGoal: '实现支付对接',
      status: 'completed',
      maxTime: 600,
      maxTokens: 0,
      maxChats: 0,
      currentTokens: 0,
      currentChats: 1,
      workingDir: workDir,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    sqlite.createLog({
      id: 'l1', runId, sender: 'result', message: '支付对接完成，沙箱验证通过',
      isSafe: true, requiresApproval: false, isApproved: true, timestamp: new Date().toISOString(),
    });

    llmState.respond = JSON.stringify({
      results: [{ criterion: '沙箱支付成功', passed: true, reason: '沙箱验证通过' }],
      summary: '支付对接完成',
      memory_notes: {
        round_summary: '完成微信支付对接并通过沙箱验证',
        lessons: ['微信支付沙箱需要单独的商户号配置'],
        decisions: ['支付SDK选 wechatpay-v3'],
        skill: {
          title: '微信支付对接SOP',
          applies_when: '新增支付渠道时',
          steps: ['申请商户号', '配置密钥', '对接下单接口', '沙箱验证'],
        },
      },
    });

    await pipeline.settleDispatchedCard(cardId, runId);

    const card = sqlite.getCard(cardId);
    expect(card.status).toBe('done');

    // L1: 轮次记忆 as a card comment
    const comments = sqlite.listCardComments(cardId);
    expect(comments.some((c: any) => c.content.includes('轮次记忆') && c.content.includes('微信支付对接'))).toBe(true);

    // L2: ledgers persisted with date + card ref
    const lessons = fs.readFileSync(path.join(workDir, 'memory', 'LESSONS.md'), 'utf8');
    expect(lessons).toContain('商户号配置');
    expect(lessons).toContain(cardId);
    const decisions = fs.readFileSync(path.join(workDir, 'memory', 'DECISIONS.md'), 'utf8');
    expect(decisions).toContain('wechatpay-v3');

    // M-C5: learned SOP on disk
    const skillsDir = path.join(workDir, 'memory', 'skills');
    expect(fs.existsSync(skillsDir)).toBe(true);
    expect(fs.readdirSync(skillsDir).some(f => f.includes('微信支付对接SOP'))).toBe(true);

    // 归档层: RAG doc row created for the extraction
    const doc = sqlite.db.prepare('SELECT title, category FROM knowledge_docs WHERE category LIKE ?').get('memory/MemBoard%');
    expect(doc).toBeTruthy();
    expect(doc.title).toContain('记忆提炼');

    // M-C6c: worker skipped task-context.md → settlement auto-generates it ON
    // the card branch (working tree is restored to its previous branch after).
    const tc = execSync('git show feat/mem-flow:task-context.md', { cwd: workDir, encoding: 'utf8' });
    expect(tc).toContain('# 任务记忆：实现支付对接');
    expect(tc).toContain('## 需求要点');
    expect(tc).toContain('轮次记忆');
    expect(tc).toContain('微信支付对接'); // round summary content
    // committed on the branch
    const gitLog = execSync('git log feat/mem-flow --oneline -2', { cwd: workDir, encoding: 'utf8' });
    expect(gitLog).toContain('task-context');
  });
});
