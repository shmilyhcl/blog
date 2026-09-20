import { useState, useEffect, useCallback } from 'react';
import type { ChecklistItem } from '../../../types';

export function useCardChecklist(boardId: string | null, cardId: string | null) {
  const [items, setItems] = useState<ChecklistItem[]>([]);

  const refresh = useCallback(async () => {
    if (!boardId || !cardId) { setItems([]); return; }
    try {
      const r = await fetch(`/api/boards/${boardId}/cards/${cardId}/checklist`);
      if (r.ok) {
        const data = await r.json();
        setItems(data.items || []);
      }
    } catch {}
  }, [boardId, cardId]);

  useEffect(() => { refresh(); }, [refresh]);

  const addItem = useCallback(async (title: string) => {
    if (!boardId || !cardId) return;
    await fetch(`/api/boards/${boardId}/cards/${cardId}/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    await refresh();
  }, [boardId, cardId, refresh]);

  const toggleItem = useCallback(async (id: string, done: boolean) => {
    if (!boardId || !cardId) return;
    await fetch(`/api/boards/${boardId}/cards/${cardId}/checklist/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ done: done ? 1 : 0 }),
    });
    await refresh();
  }, [boardId, cardId, refresh]);

  const updateItem = useCallback(async (id: string, patch: Partial<ChecklistItem>) => {
    if (!boardId || !cardId) return;
    await fetch(`/api/boards/${boardId}/cards/${cardId}/checklist/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await refresh();
  }, [boardId, cardId, refresh]);

  const deleteItem = useCallback(async (id: string) => {
    if (!boardId || !cardId) return;
    await fetch(`/api/boards/${boardId}/cards/${cardId}/checklist/${id}`, { method: 'DELETE' });
    await refresh();
  }, [boardId, cardId, refresh]);

  return { items, refresh, addItem, toggleItem, updateItem, deleteItem };
}
