/**
 * Context & Memory layer tests (M-C1/M-C2) — ledgers, tails, SOP files, and
 * branch-carried task memory read back via git (real repo).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let workDir: string;

const git = (cmd: string) => execSync(`git ${cmd}`, {
  cwd: workDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
});

beforeAll(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxmem-test-'));
  git('init -b main');
  git('config user.email t@t.local');
  git('config user.name t');
  fs.writeFileSync(path.join(workDir, 'a.txt'), 'a\n');
  git('add -A');
  git('commit -m init');
});

afterAll(() => {
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('contextMemory ledgers', () => {
  it('appends dated card-referenced entries and reads them back', async () => {
    const cm = await import('./contextMemory');
    const r = cm.appendMemoryLedger(workDir, 'card-1', {
      lessons: ['sqlite WAL 下 don\'t hold read txns'],
      decisions: ['联调合并用代码做，不用模型'],
    });
    expect(r.lessons).toBe(1);
    expect(r.decisions).toBe(1);

    const proj = cm.readProjectMemory(workDir);
    expect(proj.lessons).toContain('card-1');
    expect(proj.lessons).toContain('sqlite WAL');
    expect(proj.decisions).toContain('联调合并用代码做');

    // injection format carries both ledgers with their section headers
    const block = cm.formatMemoryInjection({ user: '不做平台化', decisions: proj.decisions, lessons: proj.lessons, skillsIndex: [] });
    expect(block).toContain('【全局记忆 · 用户铁律与偏好】');
    expect(block).toContain('不做平台化');
    expect(block).toContain('【踩坑账本 · 最近（不要重犯）】');
    // M-C6: decisions header carries newest-wins semantics
    expect(block).toContain('以时间最新的一条为准');
  });

  it('dedupes near-duplicate entries on append (M-C6)', async () => {
    const cm = await import('./contextMemory');
    const dir = workDir; // shared repo dir — use a distinct card ref
    const first = cm.appendMemoryLedger(dir, 'card-dup', {
      lessons: ['微信支付沙箱需要单独的商户号配置'],
    });
    expect(first.lessons).toBe(1);

    // Paraphrase of the same lesson → skipped
    const dup = cm.appendMemoryLedger(dir, 'card-dup2', {
      lessons: ['微信支付沙箱需要单独商户号配置'],
    });
    expect(dup.lessons).toBe(0);
    expect(dup.skippedDuplicates).toBe(1);

    // Genuinely different lesson → appended
    const other = cm.appendMemoryLedger(dir, 'card-dup3', {
      lessons: ['ssh BatchMode 下首次连接需要 accept-new 指纹策略'],
    });
    expect(other.lessons).toBe(1);
    expect(other.skippedDuplicates).toBe(0);

    const proj = cm.readProjectMemory(dir);
    expect(proj.lessons.match(/商户号/g)?.length).toBe(1);
  });

  it('tails ledgers within budget, keeping the most recent lines', async () => {
    const cm = await import('./contextMemory');
    const long = Array.from({ length: 40 }, (_, i) => `- entry ${i}`).join('\n');
    const tail = cm.memoryTail(long, 120);
    expect(tail.length).toBeLessThanOrEqual(160); // budget + truncation marker
    expect(tail).toContain('- entry 39'); // most recent kept
    expect(tail).not.toContain('- entry 0'); // oldest dropped
  });

  it('skips duplicate-titled SOPs and stores steps', async () => {
    const cm = await import('./contextMemory');
    const skill = { title: '飞书任务接入 SOP', appliesWhen: '新增飞书连接器时', steps: ['读 config', '写 fetchCommand', '联调回写'] };
    const p1 = cm.saveSkillSop(workDir, skill);
    expect(p1).toBeTruthy();
    const p2 = cm.saveSkillSop(workDir, skill);
    expect(p2).toBeNull(); // same title → already learned
    const content = fs.readFileSync(p1!, 'utf8');
    expect(content).toContain('适用场景');
    expect(content).toContain('写 fetchCommand');
    expect(cm.readProjectMemory(workDir).skillsIndex).toContain('飞书任务接入-SOP');
  });
});

describe('L1 task memory on branch', () => {
  it('reads task-context.md back from the branch', async () => {
    const cm = await import('./contextMemory');
    // No branch file yet
    expect(await cm.readTaskContextFromBranch(workDir, 'feat/tc')).toBeNull();

    git('checkout -b feat/tc');
    fs.writeFileSync(path.join(workDir, 'task-context.md'),
      '## 需求要点\n对接支付\n\n## 关键决定\n用微信支付\n\n## 遗留问题\n沙箱凭据待补\n\n## 验证方式\nnpm test');
    git('add -A');
    git("commit -m 'task context'");
    git('checkout main');

    const ctx = await cm.readTaskContextFromBranch(workDir, 'feat/tc');
    expect(ctx).toContain('关键决定');
    expect(ctx).toContain('沙箱凭据待补');
  });
});
