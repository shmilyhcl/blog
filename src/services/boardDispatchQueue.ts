/**
 * Board Dispatch Queue & Concurrency / Budget Gate
 *
 * Enforces a global concurrency limit across cards dispatched on boards,
 * preventing multiple Claude/CLI agent processes from exhausting host CPU/RAM
 * and triggering API rate-limit cascades or unexpected billing spikes.
 * Also checks daily budget caps before dispatching.
 */

import { getCard, updateCard, updateCardAgent, getSetting } from '../db/sqlite';
import { getMetrics } from '../agent/metrics';

export interface QueuedDispatchItem {
  boardId: string;
  cardId: string;
  executor: string;
  nodeId?: string;
  workingDir?: string;
  queuedAt: string;
}

export interface DispatchExecutionResult {
  queued: boolean;
  position?: number;
  runId?: string;
  executor?: string;
  nodeId?: string;
  nodeName?: string;
  routingReason?: string;
  failoverFrom?: string;
}

export type DispatchExecutorFn = (item: QueuedDispatchItem) => Promise<{
  runId: string;
  executor: string;
  nodeId?: string;
  nodeName?: string;
  routingReason?: string;
  failoverFrom?: string;
}>;

class BoardDispatchQueueManager {
  private queue: QueuedDispatchItem[] = [];
  private activeCardIds: Set<string> = new Set();
  private activeNodeByCard: Map<string, string> = new Map();
  private dispatchExecutor?: DispatchExecutorFn;

  /** Register the actual dispatch trigger function */
  public setExecutor(executor: DispatchExecutorFn) {
    this.dispatchExecutor = executor;
  }

  /** Get current max concurrency (default 2, configurable via system settings) */
  public getMaxConcurrency(): number {
    const raw = getSetting('board_max_concurrency', '2');
    const parsed = parseInt(raw, 10);
    return isNaN(parsed) || parsed < 1 ? 2 : parsed;
  }

  /** Get daily budget threshold in USD (0 = unlimited) */
  public getDailyBudgetUsd(): number {
    const raw = getSetting('board_daily_budget_usd', '0');
    const parsed = parseFloat(raw);
    return isNaN(parsed) || parsed < 0 ? 0 : parsed;
  }

  /** Current active dispatch count */
  public getActiveCount(): number {
    return this.activeCardIds.size;
  }

  /** Active count grouped by AgentNode id */
  public getActiveNodeCountsMap(): Map<string, number> {
    const map = new Map<string, number>();
    for (const nodeId of this.activeNodeByCard.values()) {
      map.set(nodeId, (map.get(nodeId) || 0) + 1);
    }
    return map;
  }

  public getActiveNodeCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.getActiveNodeCountsMap().entries()) {
      out[k] = v;
    }
    return out;
  }

  /** Get queue snapshot */
  public getQueue(): QueuedDispatchItem[] {
    return [...this.queue];
  }

  /**
   * Enqueue a card for dispatch or execute immediately if below concurrency limit.
   */
  public async enqueueOrDispatch(item: {
    boardId: string;
    cardId: string;
    executor: string;
    nodeId?: string;
    workingDir?: string;
  }): Promise<DispatchExecutionResult> {
    const card = getCard(item.cardId);
    if (!card) throw new Error('Card not found');

    // 1. Budget Gate Check
    const dailyBudget = this.getDailyBudgetUsd();
    if (dailyBudget > 0) {
      const currentCost = getMetrics().totalCostUsd;
      if (currentCost >= dailyBudget) {
        throw new Error(`已超过看板单日预算限制 ($${dailyBudget.toFixed(2)} USD)，当前消耗 $${currentCost.toFixed(2)} USD，派发已被预算闸门拦截。`);
      }
    }

    // 2. Already running check
    if (this.activeCardIds.has(item.cardId)) {
      return { queued: false, runId: card.agent_run_id || undefined, executor: item.executor, nodeId: item.nodeId };
    }

    // 3. Already in queue check
    const existingIdx = this.queue.findIndex(q => q.cardId === item.cardId);
    if (existingIdx >= 0) {
      return { queued: true, position: existingIdx + 1, executor: item.executor, nodeId: item.nodeId };
    }

    const maxConcurrency = this.getMaxConcurrency();

    // 4. Can dispatch immediately?
    if (this.activeCardIds.size < maxConcurrency) {
      this.activeCardIds.add(item.cardId);
      if (item.nodeId) this.activeNodeByCard.set(item.cardId, item.nodeId);
      try {
        if (!this.dispatchExecutor) {
          throw new Error('Dispatch executor is not initialized');
        }
        const queuedItem: QueuedDispatchItem = {
          ...item,
          queuedAt: new Date().toISOString(),
        };
        const res = await this.dispatchExecutor(queuedItem);
        if (res.nodeId) {
          this.activeNodeByCard.set(item.cardId, res.nodeId);
        }
        return {
          queued: false,
          runId: res.runId,
          executor: res.executor,
          nodeId: res.nodeId,
          nodeName: res.nodeName,
          routingReason: res.routingReason,
          failoverFrom: res.failoverFrom,
        };
      } catch (err) {
        this.activeCardIds.delete(item.cardId);
        this.activeNodeByCard.delete(item.cardId);
        throw err;
      }
    }

    // 5. Concurrency limit reached -> Enqueue
    const queuedItem: QueuedDispatchItem = {
      ...item,
      queuedAt: new Date().toISOString(),
    };
    this.queue.push(queuedItem);
    const position = this.queue.length;

    updateCardAgent(item.cardId, {
      agent_status: 'queued',
      agent_summary: `排队中（并发上限 ${maxConcurrency}，当前等待第 ${position} 位）`,
    });

    return { queued: true, position, executor: item.executor, nodeId: item.nodeId };
  }

  /**
   * Cancel a queued card
   */
  public cancelQueue(cardId: string): boolean {
    const idx = this.queue.findIndex(q => q.cardId === cardId);
    if (idx < 0) return false;

    this.queue.splice(idx, 1);
    updateCardAgent(cardId, {
      agent_status: 'idle',
      agent_summary: '已取消排队',
    });

    // Re-index waiting positions in summary for remaining queued items
    this.queue.forEach((q, i) => {
      updateCardAgent(q.cardId, {
        agent_summary: `排队中（并发上限 ${this.getMaxConcurrency()}，当前等待第 ${i + 1} 位）`,
      });
    });

    return true;
  }

  /**
   * Called when a dispatched card finishes execution (completed, failed, interrupted).
   * Frees a concurrency slot and triggers next item in queue.
   */
  public async notifyDispatchFinished(cardId: string): Promise<void> {
    this.activeCardIds.delete(cardId);
    this.activeNodeByCard.delete(cardId);
    await this.processNextInQueue();
  }

  /**
   * Attempt to process next item from queue if slots are available.
   */
  public async processNextInQueue(): Promise<void> {
    const maxConcurrency = this.getMaxConcurrency();
    // 优先级消费：卡片 priority 高者插队（同优先级保持入队 FIFO）。
    if (this.queue.length > 1) {
      const originalIndex = new Map(this.queue.map((q, i) => [q.cardId, i]));
      const prioOf = (cardId: string): number => {
        try { return getCard(cardId)?.priority ?? 0; } catch { return 0; }
      };
      this.queue.sort((x, y) => {
        const px = prioOf(x.cardId);
        const py = prioOf(y.cardId);
        if (px !== py) return py - px;
        return (originalIndex.get(x.cardId) ?? 0) - (originalIndex.get(y.cardId) ?? 0);
      });
    }
    while (this.activeCardIds.size < maxConcurrency && this.queue.length > 0) {
      const nextItem = this.queue.shift();
      if (!nextItem) break;

      // Update positions for remaining items
      this.queue.forEach((q, i) => {
        updateCardAgent(q.cardId, {
          agent_summary: `排队中（并发上限 ${maxConcurrency}，当前等待第 ${i + 1} 位）`,
        });
      });

      this.activeCardIds.add(nextItem.cardId);
      if (nextItem.nodeId) this.activeNodeByCard.set(nextItem.cardId, nextItem.nodeId);
      try {
        if (this.dispatchExecutor) {
          const res = await this.dispatchExecutor(nextItem);
          if (res.nodeId) {
            this.activeNodeByCard.set(nextItem.cardId, res.nodeId);
          }
        }
      } catch (err: any) {
        this.activeCardIds.delete(nextItem.cardId);
        this.activeNodeByCard.delete(nextItem.cardId);
        updateCardAgent(nextItem.cardId, {
          agent_status: 'failed',
          agent_summary: `队列自动派发启动失败: ${err.message}`,
        });
        updateCard(nextItem.cardId, { status: 'review' });
        // Exception push: a queued card that fails to START (all nodes
        // exhausted, routing error, …) must not fail silently — the user
        // is explicitly waiting on the DAG auto-advance here.
        void import('../integrations/notify').then(m =>
          m.notifyFeishu(`排队卡片派发启动失败`, [
            `**卡片 ID:** ${nextItem.cardId}`,
            `**原因:** ${String(err?.message || err).slice(0, 300)}`,
            '已在看板置为 review，可检查 Agent 节点额度/在线状态后重新派发。',
          ], { success: false })
        ).catch(() => { /* best effort */ });
      }
    }
  }

  /** Testing helper to reset queue state */
  public _resetForTest(): void {
    this.queue = [];
    this.activeCardIds.clear();
    this.activeNodeByCard.clear();
  }
}

export const boardDispatchQueue = new BoardDispatchQueueManager();
