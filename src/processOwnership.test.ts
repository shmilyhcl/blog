import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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
vi.mock('./llm', () => ({
  callUnifiedLlm: vi.fn(async () => JSON.stringify({ thought: 'x', speakToUser: 'x', isTaskFinished: false })),
  selectModelForTask: () => 'mock', getGenAi: vi.fn(), safeJsonParse: JSON.parse,
  extractJsonFromLlm: JSON.parse, getFallbackProvider: () => 'mock',
  llmFailureCount: new Map(), MAX_LLM_FAILURES_BEFORE_FALLBACK: 3,
}));
vi.mock('./agent/metrics', () => ({
  trackApiCall: vi.fn(), trackTokens: vi.fn(), trackCost: vi.fn(),
  trackRunOutcome: vi.fn(), trackPoolHit: vi.fn(), trackPoolMiss: vi.fn(),
  trackRoundDuration: vi.fn(), getMetrics: vi.fn(() => ({})),
}));
vi.mock('./agent/todo', () => ({ initTodoList: vi.fn(), updateTodoItem: vi.fn(), getTodoList: vi.fn(() => []) }));
vi.mock('./context-manager', () => ({ compressHistory: vi.fn(() => '') }));
vi.mock('./safetyRules', () => ({
  evaluateToolSafety: vi.fn(() => ({ decision: 'allow', isSafe: true, requiresApproval: false, reason: 'mock' })),
  isDirectlySafeTool: vi.fn(() => true),
  reviewLlmSafetyResponse: vi.fn(() => ({ isSafe: true, requiresApproval: false, reason: 'mock' })),
}));

import { activeClaudeChildren, killChildrenForRun } from './agentRunner';
import type { ChildProcessWithoutNullStreams } from 'child_process';

function fakeChild(): ChildProcessWithoutNullStreams & { kill: ReturnType<typeof vi.fn> } {
  const child = {
    killed: false,
    kill: vi.fn(function (this: { killed: boolean }) { this.killed = true; return true; }),
    stdin: null, stdout: null, stderr: null, stdio: [] as any,
    pid: 12345, connected: false, exitCode: null, signalCode: null,
    spawnargs: [], spawnfile: 'claude', killSignal: 'SIGTERM' as any,
    on: vi.fn(), once: vi.fn(), off: vi.fn(), emit: vi.fn(), listenerCount: vi.fn(() => 0),
    addListener: vi.fn(), removeListener: vi.fn(), removeAllListeners: vi.fn(),
    setMaxListeners: vi.fn(), getMaxListeners: vi.fn(() => 10), listeners: vi.fn(() => []),
    rawListeners: vi.fn(() => []), emitWarning: vi.fn(), eventNames: vi.fn(() => []),
  } as unknown as ChildProcessWithoutNullStreams & { kill: ReturnType<typeof vi.fn> };
  return child;
}

beforeEach(() => activeClaudeChildren.clear());
afterEach(() => { activeClaudeChildren.clear(); vi.clearAllMocks(); });

it('kills the main child and every per-task parallel child of the run', () => {
  const main = fakeChild();
  const task1 = fakeChild();
  const task2 = fakeChild();
  const foreign = fakeChild();
  activeClaudeChildren.set('run-1', main);
  activeClaudeChildren.set('multi-run-1-task-a', task1);
  activeClaudeChildren.set('multi-run-1-task-b', task2);
  activeClaudeChildren.set('run-2', foreign); // different run — untouched
  activeClaudeChildren.set('multi-run-10-task-a', fakeChild()); // prefix must not leak ('run-1' vs 'run-10')

  const killed = killChildrenForRun('run-1');

  expect(killed).toBe(3);
  expect(main.kill).toHaveBeenCalledWith('SIGTERM');
  expect(task1.kill).toHaveBeenCalledWith('SIGTERM');
  expect(task2.kill).toHaveBeenCalledWith('SIGTERM');
  expect(foreign.kill).not.toHaveBeenCalled();
});

it('skips already-killed children when counting', () => {
  const dead = fakeChild();
  (dead as any).killed = true;
  const alive = fakeChild();
  activeClaudeChildren.set('run-1', dead);
  activeClaudeChildren.set('multi-run-1-task-a', alive);

  expect(killChildrenForRun('run-1')).toBe(1);
  expect(dead.kill).not.toHaveBeenCalled();
  expect(alive.kill).toHaveBeenCalled();
});

it('returns 0 when the run has no live children', () => {
  expect(killChildrenForRun('run-none')).toBe(0);
});
