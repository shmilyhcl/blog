import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// ─── Shared mock state ──────────────────────────────────────────────────────
const state = vi.hoisted(() => ({
  run: null as any,
  logs: [] as any[],
  updateRunCalls: [] as any[],
}));

vi.mock('./db/sqlite', () => ({
  getRun: () => state.run ? { ...state.run } : undefined,
  getRuns: () => [],
  getLogs: () => [...state.logs],
  updateRun: (patch: any) => { state.updateRunCalls.push(patch); if (state.run) Object.assign(state.run, patch); },
  createLog: (log: any) => state.logs.push(log),
  updateLogApproval: vi.fn(),
  // Return a truthy marker for the reqConfirmed_ flag so the step skips
  // requirements analysis and goes straight to the decision round.
  getSetting: (key: string, fallback: any) => key.startsWith('reqConfirmed_') ? 'confirmed' : fallback,
  setSetting: vi.fn(),
  getSubTasks: () => [],
  getProjectMemory: vi.fn(), upsertProjectMemory: vi.fn(),
  addCollectedItem: vi.fn(), addSubTask: vi.fn(), updateSubTask: vi.fn(), db: {},
}));
vi.mock('./mcpserver', () => ({
  executeMcpCall: vi.fn(async () => ({ success: true, result: 'ok', tokensConsumed: 0 })),
  mcpToolsList: [],
}));
vi.mock('./projectTooling', () => ({
  ensureGitRepo: vi.fn(), commitRunChanges: vi.fn(),
  generateVerificationCommand: vi.fn(), runVerification: vi.fn(),
}));
vi.mock('./llm', () => ({
  callUnifiedLlm: vi.fn(async () => JSON.stringify({ thought: 'continue', speakToUser: 'ok', isTaskFinished: false })),
  selectModelForTask: () => 'mock', getGenAi: vi.fn(), safeJsonParse: JSON.parse,
  extractJsonFromLlm: JSON.parse, getFallbackProvider: () => 'mock',
  handleLlmFailure: vi.fn(() => null),
  llmFailureCount: new Map(), MAX_LLM_FAILURES_BEFORE_FALLBACK: 3,
}));
vi.mock('./agent/metrics', () => ({
  trackApiCall: vi.fn(), trackTokens: vi.fn(), trackCost: vi.fn(),
  trackRunOutcome: vi.fn(), trackPoolHit: vi.fn(), trackPoolMiss: vi.fn(),
  trackRoundDuration: vi.fn(), getMetrics: vi.fn(() => ({})),
}));
vi.mock('./agent/todo', () => ({
  initTodoList: vi.fn(), updateTodoItem: vi.fn(), getTodoList: vi.fn(() => []),
}));
vi.mock('./context-manager', () => ({ compressHistory: vi.fn(() => '') }));
vi.mock('./safetyRules', () => ({
  evaluateToolSafety: vi.fn(() => ({ isSafe: true, requiresApproval: false, reason: 'mock' })),
  isDirectlySafeTool: vi.fn(() => true),
  reviewLlmSafetyResponse: vi.fn(() => ({ isSafe: true, requiresApproval: false, reason: 'mock' })),
}));

import { runTaskAgentStep } from './agentRunner';
import type { AgentRun } from './types';

const baseRun: AgentRun = {
  id: 'exit-test', agentType: 'task-automation', agentMode: 'simulated',
  status: 'running', targetGoal: 'demo', currentChats: 0, currentTokens: 0,
  maxChats: 10, maxTokens: 20000, maxTime: 120,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  state.run = null; state.logs = []; state.updateRunCalls = [];
  vi.clearAllTimers(); vi.useRealTimers();
});

// ─── 1. Limit exits are failures, not successes ──────────────────────────────
it('settles failed when the max-chats limit is reached without goal confirmation', async () => {
  state.run = { ...baseRun, currentChats: 10 };
  await runTaskAgentStep('exit-test');
  expect(state.run.status).toBe('failed');
});

it('settles failed when the token cap is exhausted', async () => {
  state.run = { ...baseRun, currentTokens: 20000 };
  await runTaskAgentStep('exit-test');
  expect(state.run.status).toBe('failed');
});

it('settles failed when the time limit is exceeded', async () => {
  state.run = { ...baseRun, createdAt: new Date(Date.now() - 1000 * 600).toISOString(), maxTime: 120 };
  await runTaskAgentStep('exit-test');
  expect(state.run.status).toBe('failed');
});

it('keeps a run within limits going', async () => {
  state.run = { ...baseRun };
  const step = runTaskAgentStep('exit-test');
  // Flush microtasks so the decision round (mocked LLM) resolves; the 2500ms
  // re-entry timer stays pending under fake timers.
  await vi.advanceTimersByTimeAsync(0);
  await step;
  expect(state.run.status).toBe('running');
  // The step scheduled its next iteration instead of settling.
  expect(state.updateRunCalls.some(u => u.status && u.status !== 'running')).toBe(false);
});

// ─── 2. concludeRun terminal-state guard ────────────────────────────────────
it('a later limit check cannot overwrite an already-settled terminal status', async () => {
  state.run = { ...baseRun, currentTokens: 20000 };
  // First settlement: token exhaustion → failed
  await runTaskAgentStep('exit-test');
  expect(state.run.status).toBe('failed');

  state.updateRunCalls.length = 0;
  // Second settlement attempt (as if a completed raced in afterwards)
  state.run = { ...baseRun, currentChats: 10, status: 'failed' };
  await runTaskAgentStep('exit-test');
  // The terminal guard swallowed it — status is untouched and no update re-wrote it
  expect(state.updateRunCalls).toHaveLength(0);
  expect(state.run.status).toBe('failed');
});
