import { useState, useEffect, useCallback, useRef } from 'react';
import type { Card } from '../../../types';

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
  createCard: (input: { title: string; description?: string; sprint_id?: string }) => Promise<Card>;
  updateCard: (id: string, patch: Partial<Card>) => Promise<Card>;
  deleteCard: (id: string) => Promise<void>;
  saveLayout: (items: LayoutItem[]) => void; // debounced
  refresh: () => Promise<void>;
}

const safeJson = async (res: Response) => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

export function useCards(boardId: string | null): UseCardsReturn {
  const [cards, setCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    if (!boardId) { setCards([]); return; }
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/cards`);
      const data = await safeJson(res);
      setCards(data.cards || []);
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => { refresh(); }, [refresh]);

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
    await fetch(`/api/boards/${boardId}/cards/${id}`, { method: 'DELETE' });
    await refresh();
  };

  const saveLayout: UseCardsReturn['saveLayout'] = (items) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      if (!boardId) return;
      await fetch(`/api/boards/${boardId}/cards/bulk-update-layout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items })
      });
    }, 300);
  };

  // Cleanup timer on unmount
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  return { cards, loading, createCard, updateCard, deleteCard, saveLayout, refresh };
}
