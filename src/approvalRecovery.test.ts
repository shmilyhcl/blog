import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ run: { id: 'audit-task', agentType: 'task-automation', agentMode: 'simulated', status: 'awaiting_approval', targetGoal: 'Summarize local notes', currentChats: 1, currentTokens: 0, maxChats: 10, maxTokens: 20000, maxTime: 120, createdAt: new Date().toISOString(), workingDir: '/tmp' }, logs: [] as any[] }));
vi.mock('./db/sqlite.ts', () => ({
  getRun: () => ({ ...state.run }), getRuns: () => [], getLogs: () => [...state.logs],
  updateRun: (patch: any) => Object.assign(state.run, patch), createLog: (log: any) => state.logs.push(log),
  updateLogApproval: vi.fn(), getSetting: (_: string, fallback: string) => fallback,
  setSetting: vi.fn(), getSubTasks: () => [], getProjectMemory: vi.fn(), upsertProjectMemory: vi.fn(),
  addCollectedItem: vi.fn(), addSubTask: vi.fn(), updateSubTask: vi.fn(), db: {},
}));
vi.mock('./mcpserver.ts', () => ({
  executeMcpCall: vi.fn(async () => ({ success: true, result: 'Mock notes', tokensConsumed: 0 })), mcpToolsList: [],
}));
vi.mock('./projectTooling.ts', () => ({ ensureGitRepo: vi.fn(), commitRunChanges: vi.fn(), generateVerificationCommand: vi.fn(), runVerification: vi.fn() }));
vi.mock('./llm.ts', () => ({
  callUnifiedLlm: vi.fn(async () => JSON.stringify({ thought: 'Continue research', speakToUser: 'Continuing', isTaskFinished: false })),
  selectModelForTask: () => 'mock', getGenAi: vi.fn(), safeJsonParse: JSON.parse, extractJsonFromLlm: JSON.parse,
  getFallbackProvider: () => 'mock', llmFailureCount: new Map(), MAX_LLM_FAILURES_BEFORE_FALLBACK: 3,
}));

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
it('approval preserves task identity and schedules the Task Agent rather than the developer', async () => {
  vi.useFakeTimers();
  state.logs.push({ id: 'approval', sender: 'agent_auth', timestamp: new Date().toISOString(), requiresApproval: true, isApproved: false, message: 'Tool "read_file" requires approval. Parameters: {"path":"notes.txt"}' });
  const { resumeDeveloperAgentAfterApproval } = await import('./agentRunner.ts');
  const { callUnifiedLlm } = await import('./llm.ts');
  await resumeDeveloperAgentAfterApproval(state.run.id, true);
  expect(state.run.agentType).toBe('task-automation');
  expect(state.run.status).toBe('running');
  await vi.advanceTimersByTimeAsync(2000);
  expect(callUnifiedLlm).toHaveBeenCalledTimes(1);
  expect(vi.mocked(callUnifiedLlm).mock.calls[0][0].prompt).toContain('Task Automation Agent');
});
