// ─── Basic Metrics Collection ───────────────────────────────────────────────
interface AgentMetrics {
  totalApiCalls: number;
  totalTokensConsumed: number;
  totalCostUsd: number;
  successfulRuns: number;
  failedRuns: number;
  connectionPoolHits: number;
  connectionPoolMisses: number;
  avgRoundDurationMs: number;
  _roundDurations: number[];
}

const metrics: AgentMetrics = {
  totalApiCalls: 0, totalTokensConsumed: 0, totalCostUsd: 0,
  successfulRuns: 0, failedRuns: 0,
  connectionPoolHits: 0, connectionPoolMisses: 0,
  avgRoundDurationMs: 0, _roundDurations: [],
};

export function trackApiCall(): void { metrics.totalApiCalls++; }
export function trackTokens(n: number): void { metrics.totalTokensConsumed += n; }
export function trackCost(usd: number): void { metrics.totalCostUsd += usd; }
export function trackRunOutcome(success: boolean): void {
  if (success) metrics.successfulRuns++; else metrics.failedRuns++;
}
export function trackPoolHit(): void { metrics.connectionPoolHits++; }
export function trackPoolMiss(): void { metrics.connectionPoolMisses++; }
export function trackRoundDuration(ms: number): void {
  metrics._roundDurations.push(ms);
  if (metrics._roundDurations.length > 100) metrics._roundDurations.shift();
  metrics.avgRoundDurationMs = Math.round(
    metrics._roundDurations.reduce((a, b) => a + b, 0) / metrics._roundDurations.length
  );
}

export function getMetrics(): Omit<AgentMetrics, '_roundDurations'> {
  const { _roundDurations, ...rest } = metrics;
  return rest;
}
