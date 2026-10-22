import { beforeEach, expect, it, vi } from 'vitest';
import type { SubTask } from './types';

vi.mock('./db/sqlite', () => ({
  getRun: vi.fn(), getRuns: () => [], getLogs: () => [], updateRun: vi.fn(),
  createLog: vi.fn(), getSetting: (_key: string, fallback: unknown) => fallback,
  setSetting: vi.fn(), getSubTasks: () => [], updateLogApproval: vi.fn(),
  addCollectedItem: vi.fn(), getProjectMemory: vi.fn(), upsertProjectMemory: vi.fn(),
  addSubTask: vi.fn(), updateSubTask: vi.fn(), db: {},
}));
vi.mock('./mcpserver', () => ({ executeMcpCall: vi.fn(), mcpToolsList: [] }));
vi.mock('./projectTooling', () => ({
  ensureGitRepo: vi.fn(), commitRunChanges: vi.fn(),
  generateVerificationCommand: vi.fn(), runVerification: vi.fn(),
}));
vi.mock('./llm', async importOriginal => ({
  ...await importOriginal<typeof import('./llm')>(), callUnifiedLlm: vi.fn(),
}));
vi.mock('child_process', () => ({ spawn: vi.fn(), execSync: vi.fn(() => ''), execFileSync: vi.fn(() => '') }));
vi.mock('fs', () => ({ existsSync: vi.fn(() => false), readFileSync: vi.fn() }));

import { callUnifiedLlm } from './llm';
import { reviewCodeQuality } from './agentRunner';

const task = { title: 'Review example', description: 'Check local code' } as SubTask;
beforeEach(() => vi.clearAllMocks());

it.each([
  JSON.stringify({ summary: '需要修复', issues: '❌ 缺少边界检查' }),
  '```json\n{"summary":"需要修复","issues":"❌ 缺少边界检查"}\n```',
])('reads summary and issues from a JSON response: %s', async raw => {
  vi.mocked(callUnifiedLlm).mockResolvedValue(raw);
  const result = await reviewCodeQuality('review-test', '/mock-project', task);
  expect(result.summary).toBe('需要修复');
  expect(result.issues).toContain('❌ 缺少边界检查');
  expect(result.passed).toBe(false);
});

it('accepts a valid summary when optional issues are omitted', async () => {
  vi.mocked(callUnifiedLlm).mockResolvedValue('{"summary":"代码结构合理"}');
  const result = await reviewCodeQuality('review-test', '/mock-project', task);
  expect(result.summary).toBe('代码结构合理');
  expect(result.passed).toBe(true);
});

it.each(['not JSON', 'null', '[]', '42', '{}', '{"summary":12}', '{"summary":"ok","issues":[]}', '{"summary":"ok","issues":false}'])('does not pass malformed review data: %s', async raw => {
  vi.mocked(callUnifiedLlm).mockResolvedValue(raw);
  const result = await reviewCodeQuality('review-test', '/mock-project', task);
  expect(result.passed).toBe(false);
  expect(result.summary).toBe('代码审查返回格式无效');
  expect(result.issues).toContain('❌');
});

it('does not default to success when the LLM request throws', async () => {
  vi.mocked(callUnifiedLlm).mockRejectedValue(new Error('offline provider'));
  const result = await reviewCodeQuality('review-test', '/mock-project', task);
  expect(result.passed).toBe(false);
  expect(result.summary).toBe('代码审查失败');
});
