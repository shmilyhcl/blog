/**
 * Ledger consolidation (M-C6b) — LLM-merged entries rebuild files in the
 * deterministic format with .bak backups; LLM failure keeps originals.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const llmState = vi.hoisted(() => ({
  respond: '{}',
  fail: false,
}));

vi.mock('../llm', () => ({
  callUnifiedLlm: vi.fn(async () => {
    if (llmState.fail) throw new Error('model down');
    return llmState.respond;
  }),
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

let workDir: string;

beforeAll(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consolidate-test-'));
});

beforeEach(() => {
  llmState.respond = '{}';
  llmState.fail = false;
  fs.rmSync(path.join(workDir, 'memory'), { recursive: true, force: true });
});

function seedLedger(file: string, lines: string[]) {
  fs.mkdirSync(path.join(workDir, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'memory', file), lines.join('\n') + '\n');
}

describe('memoryConsolidation.consolidateLedgers', () => {
  it('merges duplicates and rebuilt files in deterministic format with .bak backups', async () => {
    const { consolidateLedgers } = await import('./memoryConsolidation');
    seedLedger('LESSONS.md', [
      '- 2026-11-01 [card-a] 微信支付沙箱需要单独商户号',
      '- 2026-11-03 [card-b] 微信支付沙箱需要单独的商户号配置',
      '- 2026-11-05 [card-c] ssh 首次连接要 accept-new',
    ]);
    seedLedger('DECISIONS.md', [
      '- 2026-11-01 [card-x] 支付选 stripe',
      '- 2026-11-04 [card-y] 支付改选微信支付',
    ]);

    llmState.respond = JSON.stringify({
      lessons: [
        { date: '2026-11-01', ref: 'card-a,card-b', text: '微信支付沙箱需要单独商户号' },
        { date: '2026-11-05', ref: 'card-c', text: 'ssh 首次连接要 accept-new' },
      ],
      decisions: [
        { date: '2026-11-04', ref: 'card-y', text: '支付选微信支付（取代 card-x 的 stripe 决策）' },
      ],
    });

    const r = await consolidateLedgers(workDir);
    expect(r.ok).toBe(true);
    expect(r.lessonsBefore).toBe(3);
    expect(r.lessonsAfter).toBe(2);
    expect(r.decisionsBefore).toBe(2);
    expect(r.decisionsAfter).toBe(1);
    expect(r.backups).toHaveLength(2);

    const lessons = fs.readFileSync(path.join(workDir, 'memory', 'LESSONS.md'), 'utf8');
    expect(lessons).toMatch(/^- 2026-11-01 \[card-a,card-b\] 微信支付沙箱需要单独商户号$/m);
    const bak = fs.readFileSync(path.join(workDir, 'memory', 'LESSONS.md.bak'), 'utf8');
    expect(bak).toContain('card-b');
    const decisions = fs.readFileSync(path.join(workDir, 'memory', 'DECISIONS.md'), 'utf8');
    expect(decisions).toContain('取代 card-x');
    expect(decisions).not.toContain('支付选 stripe');
  });

  it('fails closed: model failure leaves ledgers untouched', async () => {
    const { consolidateLedgers } = await import('./memoryConsolidation');
    seedLedger('LESSONS.md', ['- 2026-11-01 [card-a] 原始教训']);
    seedLedger('DECISIONS.md', ['- 2026-11-01 [card-b] 原始决策']);
    llmState.fail = true;

    const r = await consolidateLedgers(workDir);
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(path.join(workDir, 'memory', 'LESSONS.md'), 'utf8')).toContain('原始教训');
    expect(fs.existsSync(path.join(workDir, 'memory', 'LESSONS.md.bak'))).toBe(false);
  });

  it('no-ops cleanly on empty ledgers', async () => {
    const { consolidateLedgers } = await import('./memoryConsolidation');
    const r = await consolidateLedgers(workDir);
    expect(r.ok).toBe(true);
    expect(r.lessonsAfter).toBe(0);
  });
});
