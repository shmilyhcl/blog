import { useState, useEffect, useRef, useCallback } from 'react';
import type { Card } from '../../../types';

export function useCardDispatch(boardId: string | null, card: Card | null) {
  const [agentStatus, setAgentStatus] = useState<'idle' | 'running' | 'completed' | 'failed' | 'interrupted' | 'queued' | 'awaiting_approval'>('idle');
  const [agentSummary, setAgentSummary] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Sync from card prop whenever it changes
  useEffect(() => {
    setAgentStatus(card?.agent_status ?? 'idle');
    setAgentSummary(card?.agent_summary ?? null);
    setRunId(card?.agent_run_id ?? null);
  }, [card?.agent_status, card?.agent_summary, card?.agent_run_id, card?.id]);

  // While running, queued, or awaiting_approval, periodically re-fetch the card to pick up server-side updates
  useEffect(() => {
    if ((agentStatus !== 'running' && agentStatus !== 'queued' && agentStatus !== 'awaiting_approval') || !card || !boardId) return;
    refreshTimerRef.current = setInterval(async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        // Targeted single-card endpoint first to reduce payload by >95%
        const r = await fetch(`/api/boards/${boardId}/cards/${card.id}`);
        let fresh: Card | undefined;
        if (r.ok) {
          const data = await r.json();
          fresh = data.card;
        } else if (r.status === 404) {
          // Fallback to list in case single card route is unavailable
          const listRes = await fetch(`/api/boards/${boardId}/cards`);
          if (listRes.ok) {
            const listData = await listRes.json();
            fresh = (listData.cards as Card[]).find(c => c.id === card.id);
          }
        }
        if (fresh && (fresh.agent_status !== 'running' && fresh.agent_status !== 'queued' && fresh.agent_status !== 'awaiting_approval')) {
          setAgentStatus(fresh.agent_status);
          setAgentSummary(fresh.agent_summary);
          setRunId(fresh.agent_run_id);
          if (refreshTimerRef.current) {
            clearInterval(refreshTimerRef.current);
            refreshTimerRef.current = null;
          }
        } else if (fresh && fresh.agent_status !== agentStatus) {
          setAgentStatus(fresh.agent_status);
          setAgentSummary(fresh.agent_summary);
          setRunId(fresh.agent_run_id);
        }
      } catch {}
    }, 2000);
    return () => {
      if (refreshTimerRef.current) clearInterval(refreshTimerRef.current);
    };
  }, [agentStatus, card?.id, boardId]);

  const dispatch = useCallback(async (executor?: string, workingDir?: string | null, nodeId?: string | null) => {
    if (!card || !boardId) return;
    setAgentStatus('running');
    setAgentSummary(null);
    const r = await fetch(`/api/boards/${boardId}/cards/${card.id}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executor: executor || 'claude',
        workingDir: workingDir || undefined,
        nodeId: nodeId || undefined,
      }),
    });
    if (!r.ok) {
      setAgentStatus('failed');
      const errData = await r.json().catch(() => null);
      setAgentSummary(errData?.error || 'Dispatch failed');
      return;
    }
    const data = await r.json();
    if (data.queued) {
      setAgentStatus('queued');
      setAgentSummary(`排队中（第 ${data.position ?? 1} 位）`);
      return;
    }
    if (data.routingReason) {
      setAgentSummary(data.routingReason);
    }
    setRunId(data.runId);
  }, [boardId, card]);

  const resume = useCallback(async (executor?: string, workingDir?: string | null, nodeId?: string | null) => {
    if (!card || !boardId) return;
    setAgentStatus('running');
    setAgentSummary(null);
    const r = await fetch(`/api/boards/${boardId}/cards/${card.id}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executor: executor || 'claude',
        workingDir: workingDir || undefined,
        nodeId: nodeId || undefined,
      }),
    });
    if (!r.ok) {
      setAgentStatus(card.agent_status || 'failed');
      const errData = await r.json().catch(() => null);
      setAgentSummary(errData?.error || 'Resume failed');
      return;
    }
    const data = await r.json();
    if (data.queued) {
      setAgentStatus('queued');
      setAgentSummary(`排队中（第 ${data.position ?? 1} 位）`);
      return;
    }
    setRunId(data.runId);
  }, [boardId, card]);

  const cancelQueue = useCallback(async () => {
    if (!card || !boardId) return;
    try {
      const r = await fetch(`/api/boards/${boardId}/cards/${card.id}/cancel-queue`, {
        method: 'POST',
      });
      if (r.ok) {
        setAgentStatus('idle');
        setAgentSummary(null);
      }
    } catch {}
  }, [boardId, card]);

  const fetchLogs = useCallback(async (): Promise<Array<{ sender?: string; message?: string; timestamp?: string }> | null> => {
    if (!runId) return null;
    try {
      const r = await fetch(`/api/agent/runs/${runId}`);
      if (!r.ok) return null;
      const data = await r.json();
      return data.logs || null;
    } catch {
      return null;
    }
  }, [runId]);

  const approveRun = useCallback(async (isApproved: boolean, feedback?: string): Promise<boolean> => {
    if (!runId) return false;
    try {
      const r = await fetch(`/api/agent/runs/${runId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isApproved, feedback }),
      });
      if (r.ok) {
        setAgentStatus(isApproved ? 'running' : 'failed');
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [runId]);

  return { dispatch, resume, cancelQueue, agentStatus, agentSummary, runId, fetchLogs, approveRun };
}
