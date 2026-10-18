import { useState, useEffect, useCallback, useRef } from 'react';
import type { Card } from '../../../types';
import { showToast } from '../../feedback';

interface LayoutItem {
  id: string;
  grid_x: number;
  grid_y: number;
  grid_w: number;
  grid_h: number;
}

interface UseCardsReturn {
  cards: Card[];
  loading: boolean;
  createCard: (input: { title: string; description?: string; sprint_id?: string; status?: import('../../../types').CardStatus }) => Promise<Card>;
  updateCard: (id: string, patch: Partial<Card>) => Promise<Card>;
  deleteCard: (id: string) => Promise<void>;
  saveLayout: (items: LayoutItem[]) => void; // debounced
  refresh: (opts?: { silent?: boolean }) => Promise<void>;
}

const safeJson = async (res: Response) => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const POLL_INTERVAL_MS = 5000;

export function useCards(boardId: string | null): UseCardsReturn {
  const [cards, setCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const apply = useCallback((data: any) => {
    const next: Card[] = data.cards || [];
    setCards((prev) => {
      // Skip the state swap when nothing changed — avoids re-render churn
      // (and react-grid-layout layout resets) from idle 5s polls.
      if (
        prev.length === next.length &&
        prev.every((p, i) =>
          p.id === next[i].id &&
          p.status === next[i].status &&
          p.agent_status === next[i].agent_status &&
          p.agent_summary === next[i].agent_summary &&
          p.updated_at === next[i].updated_at &&
          p.grid_x === next[i].grid_x && p.grid_y === next[i].grid_y &&
          p.grid_w === next[i].grid_w && p.grid_h === next[i].grid_h
        )
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    if (!boardId) { setCards([]); return; }
    if (!opts?.silent) setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/cards`);
      const data = await safeJson(res);
      apply(data);
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [boardId, apply]);

  useEffect(() => { refresh(); }, [refresh]);

  // Background polling: keeps the canvas live for server-side changes —
  // source sync imports, agent-run completion, acceptance-gate settlements —
  // without user interaction. Paused while the tab is hidden.
  useEffect(() => {
    if (!boardId) return;
    pollRef.current = setInterval(() => {
      if (document.hidden) return;
      refresh({ silent: true }).catch(() => { /* transient — next tick retries */ });
    }, POLL_INTERVAL_MS);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [boardId, refresh]);

  const createCard: UseCardsReturn['createCard'] = async (input) => {
    if (!boardId) throw new Error('no board');
    const res = await fetch(`/api/boards/${boardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    const data = await safeJson(res);
    await refresh();
    return data.card;
  };

  const updateCard: UseCardsReturn['updateCard'] = async (id, patch) => {
    if (!boardId) throw new Error('no board');
    const res = await fetch(`/api/boards/${boardId}/cards/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
    const data = await safeJson(res);
    await refresh();
    return data.card;
  };

  const deleteCard: UseCardsReturn['deleteCard'] = async (id) => {
    if (!boardId) return;
    const res = await fetch(`/api/boards/${boardId}/cards/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await refresh();
  };

  const saveLayout: UseCardsReturn['saveLayout'] = (items) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      if (!boardId) return;
      try {
        const res = await fetch(`/api/boards/${boardId}/cards/bulk-update-layout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err: any) {
        showToast(`布局保存失败：${err?.message || err}`, 'error');
      }
    }, 300);
  };

  // Cleanup timer on unmount
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  return { cards, loading, createCard, updateCard, deleteCard, saveLayout, refresh };
}
