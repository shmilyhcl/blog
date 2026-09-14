import { describe, it, expect } from 'vitest';
import { compressHistory } from './context-manager';
import { isDirectlySafeTool } from './safetyRules';
import { trackApiCall, trackTokens, trackCost, trackRunOutcome, trackPoolHit, trackPoolMiss, trackRoundDuration, getMetrics } from './agent/metrics';

// ─── Context Manager Tests (canonical module: src/context-manager.ts) ───────

describe('compressHistory', () => {
  const makeLog = (i: number, sender = 'result') => ({
    id: `log-${i}`, runId: 'test', sender,
    message: `Message ${i}: ${'x'.repeat(100)}`,
    isSafe: true, requiresApproval: false, isApproved: true,
    timestamp: `2025-01-01T00:00:${String(i).padStart(2, '0')}Z`
  });

  it('returns full history when under threshold', () => {
    const logs = Array.from({ length: 5 }, (_, i) => makeLog(i));
    const result = compressHistory(logs);
    expect(result).toContain('[RESULT]');
    expect(result.length).toBeLessThan(3000);
  });

  it('compresses when over threshold', () => {
    const logs = Array.from({ length: 20 }, (_, i) => makeLog(i));
    const result = compressHistory(logs);
    expect(result).toContain('Early History');
    expect(result).toContain('Recent History');
    // Compressed result should be shorter than full expansion
    const fullLen = logs.map(l => `[${l.timestamp}] [${l.sender.toUpperCase()}]: ${l.message}`).join('\n').length;
    expect(result.length).toBeLessThan(fullLen);
  });

  it('preserves critical context (agent_to_claude, agent_auth)', () => {
    const logs = [
      { ...makeLog(0, 'agent_to_claude'), message: 'Critical prompt: do the thing' },
      ...Array.from({ length: 15 }, (_, i) => makeLog(i + 1)),
    ];
    const result = compressHistory(logs);
    expect(result).toContain('Critical Context');
    expect(result).toContain('Critical prompt');
  });

  it('respects max total chars', () => {
    const longMsg = 'x'.repeat(5000);
    const logs = Array.from({ length: 20 }, (_, i) => ({
      ...makeLog(i), message: longMsg
    }));
    const result = compressHistory(logs);
    expect(result.length).toBeLessThanOrEqual(12000);
  });

  it('caches results for same log count', () => {
    const logs = Array.from({ length: 20 }, (_, i) => makeLog(i));
    const result1 = compressHistory(logs, 'cache-test-1');
    const result2 = compressHistory(logs, 'cache-test-1');
    expect(result1).toBe(result2); // Same reference from cache
  });
});

// ─── Direct-Execution Whitelist Tests (canonical: src/safetyRules.ts) ───────

describe('isDirectlySafeTool', () => {
  it('allows whitelisted read-only tools', () => {
    expect(isDirectlySafeTool('read_file', {})).toBe(true);
    expect(isDirectlySafeTool('list_directory', {})).toBe(true);
  });

  it('does NOT direct-execute write_file / fetch_webpage (rule engine judges them)', () => {
    expect(isDirectlySafeTool('write_file', {})).toBe(false);
    expect(isDirectlySafeTool('fetch_webpage', { url: 'https://example.com' })).toBe(false);
  });

  it('allows safe bash commands', () => {
    expect(isDirectlySafeTool('execute_bash_command', { command: 'ls' })).toBe(true);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'npm test' })).toBe(true);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'npm install' })).toBe(true);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'grep hello file.txt' })).toBe(true);
  });

  it('blocks command injection via semicolons', () => {
    expect(isDirectlySafeTool('execute_bash_command', { command: 'ls; rm -rf /' })).toBe(false);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'cat file | xargs rm' })).toBe(false);
  });

  it('blocks dangerous arguments', () => {
    expect(isDirectlySafeTool('execute_bash_command', { command: 'cat /etc/passwd' })).toBe(false);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'ls -rf' })).toBe(false);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'cat .env' })).toBe(false);
  });

  it('blocks shell metacharacters', () => {
    expect(isDirectlySafeTool('execute_bash_command', { command: 'echo $(whoami)' })).toBe(false);
    expect(isDirectlySafeTool('execute_bash_command', { command: 'cat `which node`' })).toBe(false);
    expect(isDirectlySafeTool('execute_bash_command', { command: "ls 'file; rm -rf /'" })).toBe(false);
  });

  it('allows empty command', () => {
    expect(isDirectlySafeTool('execute_bash_command', { command: '' })).toBe(true);
  });
});

// ─── Metrics Tests (canonical module: src/agent/metrics.ts) ─────────────────

describe('metrics', () => {
  it('tracks API calls', () => {
    const before = getMetrics();
    trackApiCall();
    trackApiCall();
    const after = getMetrics();
    expect(after.totalApiCalls).toBe(before.totalApiCalls + 2);
  });

  it('tracks tokens and cost', () => {
    const before = getMetrics();
    trackTokens(1000);
    trackCost(0.5);
    const after = getMetrics();
    expect(after.totalTokensConsumed).toBe(before.totalTokensConsumed + 1000);
    expect(after.totalCostUsd).toBeCloseTo(before.totalCostUsd + 0.5, 4);
  });

  it('tracks run outcomes', () => {
    const before = getMetrics();
    trackRunOutcome(true);
    trackRunOutcome(false);
    const after = getMetrics();
    expect(after.successfulRuns).toBe(before.successfulRuns + 1);
    expect(after.failedRuns).toBe(before.failedRuns + 1);
  });

  it('tracks pool hits and misses', () => {
    const before = getMetrics();
    trackPoolHit();
    trackPoolMiss();
    const after = getMetrics();
    expect(after.connectionPoolHits).toBe(before.connectionPoolHits + 1);
    expect(after.connectionPoolMisses).toBe(before.connectionPoolMisses + 1);
  });

  it('calculates average round duration', () => {
    trackRoundDuration(100);
    trackRoundDuration(200);
    trackRoundDuration(300);
    const metrics = getMetrics();
    expect(metrics.avgRoundDurationMs).toBe(200);
  });
});
