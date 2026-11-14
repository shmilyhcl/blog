import { describe, it, expect, beforeEach, vi } from 'vitest';
import { boardDispatchQueue, QueuedDispatchItem } from './boardDispatchQueue';
import * as sqliteMock from '../db/sqlite';

// Mock sqlite
vi.mock('../db/sqlite', () => {
  const store = new Map<string, any>();
  const settings = new Map<string, string>();

  return {
    getCard: vi.fn((id: string) => store.get(id) || { id, title: `Card ${id}`, agent_status: 'idle', agent_summary: null }),
    updateCard: vi.fn((id: string, patch: any) => {
      const existing = store.get(id) || { id, title: `Card ${id}` };
      store.set(id, { ...existing, ...patch });
    }),
    updateCardAgent: vi.fn((id: string, patch: any) => {
      const existing = store.get(id) || { id, title: `Card ${id}` };
      store.set(id, { ...existing, ...patch });
    }),
    getSetting: vi.fn((k: string, def: string) => settings.get(k) ?? def),
    setSetting: vi.fn((k: string, v: string) => settings.set(k, v)),
    __store: store,
    __settings: settings,
  };
});

// Mock metrics
vi.mock('../agent/metrics', () => {
  let cost = 0;
  return {
    getMetrics: vi.fn(() => ({ totalCostUsd: cost })),
    __setCost: (c: number) => { cost = c; },
  };
});

describe('B1: Board Dispatch Queue & Concurrency / Budget Gate', () => {
  let executedDispatches: QueuedDispatchItem[] = [];

  beforeEach(() => {
    boardDispatchQueue._resetForTest();
    executedDispatches = [];
    boardDispatchQueue.setExecutor(async (item) => {
      executedDispatches.push(item);
      return { runId: `run-${item.cardId}`, executor: item.executor };
    });
  });

  it('dispatches immediately when below concurrency limit', async () => {
    const res = await boardDispatchQueue.enqueueOrDispatch({
      boardId: 'b1',
      cardId: 'c1',
      executor: 'claude',
    });

    expect(res.queued).toBe(false);
    expect(res.runId).toBe('run-c1');
    expect(boardDispatchQueue.getActiveCount()).toBe(1);
    expect(boardDispatchQueue.getQueue()).toHaveLength(0);
  });

  it('enqueues card when concurrency limit is reached', async () => {
    // Default max concurrency is 2
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c1', executor: 'claude' });
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c2', executor: 'claude' });
    expect(boardDispatchQueue.getActiveCount()).toBe(2);

    // 3rd card should be queued
    const res3 = await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c3', executor: 'claude' });
    expect(res3.queued).toBe(true);
    expect(res3.position).toBe(1);
    expect(boardDispatchQueue.getActiveCount()).toBe(2);
    expect(boardDispatchQueue.getQueue()).toHaveLength(1);
  });

  it('allows canceling a queued card', async () => {
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c1', executor: 'claude' });
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c2', executor: 'claude' });
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c3', executor: 'claude' });

    expect(boardDispatchQueue.getQueue()).toHaveLength(1);
    const canceled = boardDispatchQueue.cancelQueue('c3');
    expect(canceled).toBe(true);
    expect(boardDispatchQueue.getQueue()).toHaveLength(0);
  });

  it('automatically triggers next queued card when an active card finishes', async () => {
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c1', executor: 'claude' });
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c2', executor: 'claude' });
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b1', cardId: 'c3', executor: 'claude' });

    expect(executedDispatches.map(d => d.cardId)).toEqual(['c1', 'c2']);

    // When c1 finishes, c3 should be dequeued and dispatched automatically
    await boardDispatchQueue.notifyDispatchFinished('c1');

    expect(executedDispatches.map(d => d.cardId)).toEqual(['c1', 'c2', 'c3']);
    expect(boardDispatchQueue.getActiveCount()).toBe(2);
    expect(boardDispatchQueue.getQueue()).toHaveLength(0);
  });

  it('blocks dispatch when daily budget threshold is exceeded', async () => {
    const { __settings } = await import('../db/sqlite') as any;
    const { __setCost } = await import('../agent/metrics') as any;

    __settings.set('board_daily_budget_usd', '10.0');
    __setCost(10.5);

    await expect(boardDispatchQueue.enqueueOrDispatch({
      boardId: 'b1',
      cardId: 'c_expensive',
      executor: 'claude',
    })).rejects.toThrow(/预算限制/);

    // Reset settings & cost
    __settings.delete('board_daily_budget_usd');
    __setCost(0);
  });
});

describe('priority-first queue consumption (顺手度包①)', () => {
  it('higher-priority cards jump the queue; FIFO within same priority', async () => {
    boardDispatchQueue._resetForTest();
    const store = (sqliteMock as any).__store as Map<string, any>;
    const settings = (sqliteMock as any).__settings as Map<string, string>;
    settings.set('board_max_concurrency', '1');

    const order: string[] = [];
    boardDispatchQueue.setExecutor(async (item) => {
      order.push(item.cardId);
      return { runId: `run-${item.cardId}`, executor: item.executor };
    });

    // seed cards with priorities
    store.set('c-low', { id: 'c-low', title: 'low', priority: 0, agent_status: 'idle' });
    store.set('c-mid', { id: 'c-mid', title: 'mid', priority: 2, agent_status: 'idle' });
    store.set('c-high', { id: 'c-high', title: 'high', priority: 5, agent_status: 'idle' });

    // first dispatch takes the only slot immediately
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b', cardId: 'c-low', executor: 'claude' });
    expect(order).toEqual(['c-low']);

    // two queued: mid enqueued first, but high jumps ahead
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b', cardId: 'c-mid', executor: 'claude' });
    await boardDispatchQueue.enqueueOrDispatch({ boardId: 'b', cardId: 'c-high', executor: 'claude' });

    // free the slot → queue processes by priority (high jumps over mid)
    await boardDispatchQueue.notifyDispatchFinished('c-low');
    expect(order).toEqual(['c-low', 'c-high']);
    await boardDispatchQueue.notifyDispatchFinished('c-high');
    expect(order).toEqual(['c-low', 'c-high', 'c-mid']);
  });
});
