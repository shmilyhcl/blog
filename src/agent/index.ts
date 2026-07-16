// Unified exports — new modular agent modules
export * from './metrics';
export { initTodoList, updateTodoItem, getTodoList } from './todo';
export type { TodoItem, TodoList } from './todo';

// Re-export everything from legacy agentRunner.ts for backward compatibility
export {
  runDeveloperAgentStep, runTaskAgentStep, resumeDeveloperAgentAfterApproval,
  runClaudeRealAgentStep, recoverAfterRestart, getMetrics as getAgentMetrics,
  getConnectionPoolStatus, compactHistoryForRun, callUnifiedLlm,
  shutdownPool, registerMonitoredRun, unregisterMonitoredRun,
  checkAndConcludeLimits, scheduleNextStep
} from '../agentRunner';
