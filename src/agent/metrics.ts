/** Agent metrics tracking — API calls, tokens, cost, pool stats. */

interface AgentMetrics {
  totalApiCalls: number; totalTokensConsumed: number; totalCostUsd: number;
  completedRuns: number; failedRuns: number; connectionPoolHits: number;
  connectionPoolMisses: number; _roundDurations: number[];
}

const metrics: AgentMetrics = {
  totalApiCalls: 0, totalTokensConsumed: 0, totalCostUsd: 0,
  completedRuns: 0, failedRuns: 0, connectionPoolHits: 0,
  connectionPoolMisses: 0, _roundDurations: [],
};

export function trackApiCall(): void { metrics.totalApiCalls++; }
export function trackTokens(n: number): void { metrics.totalTokensConsumed += n; }
export function trackCost(usd: number): void { metrics.totalCostUsd += usd; }
export function trackRunOutcome(success: boolean): void {
  if (success) metrics.completedRuns++; else metrics.failedRuns++;
}
export function trackPoolHit(): void { metrics.connectionPoolHits++; }
export function trackPoolMiss(): void { metrics.connectionPoolMisses++; }
export function trackRoundDuration(ms: number): void { metrics._roundDurations.push(ms); }

export function getMetrics(): Omit<AgentMetrics, '_roundDurations'> & { avgRoundDurationMs: number } {
  const d = metrics._roundDurations;
  return { ...metrics, avgRoundDurationMs: d.length > 0 ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : 0 };
}
