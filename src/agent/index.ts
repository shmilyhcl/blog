/**
 * Agent module — organized exports.
 * New independent modules live here; legacy functions re-exported from agentRunner.ts.
 */

// New modular files
export { trackApiCall, trackTokens, trackCost, trackRunOutcome, trackPoolHit, trackPoolMiss, trackRoundDuration, getMetrics } from './metrics';
export { initTodoList, updateTodoItem, getTodoList } from './todo';
export type { TodoItem, TodoList } from './todo';
export { selectModelForTask, callUnifiedLlm, getGenAi } from './llm';

// Re-export legacy functions from agentRunner.ts for backward compatibility
export {
  runDeveloperAgentStep, runTaskAgentStep, resumeDeveloperAgentAfterApproval,
  runClaudeRealAgentStep, recoverAfterRestart, getConnectionPoolStatus,
  compactHistoryForRun, shutdownPool, registerMonitoredRun, unregisterMonitoredRun,
  checkAndConcludeLimits, scheduleNextStep
} from '../agentRunner';
