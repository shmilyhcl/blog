import { useState, useEffect, useCallback } from 'react';
import type { Sprint } from '../../../types';

export function useSprints(boardId: string | null) {
  const [sprints, setSprints] = useState<Sprint[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!boardId) { setSprints([]); return; }
    setLoading(true);
    try {
      const r = await fetch(`/api/boards/${boardId}/sprints`);
      if (r.ok) {
        const data = await r.json();
        setSprints(data.sprints);
      }
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => { refresh(); }, [refresh]);

  const createSprint = async (body: Partial<Sprint>) => {
    const r = await fetch(`/api/boards/${boardId}/sprints`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error('create sprint failed');
    await refresh();
  };
  const updateSprint = async (id: string, patch: Partial<Sprint>) => {
    await fetch(`/api/boards/${boardId}/sprints/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await refresh();
  };
  const deleteSprint = async (id: string) => {
    await fetch(`/api/boards/${boardId}/sprints/${id}`, { method: 'DELETE' });
    await refresh();
  };
  const activateSprint = async (id: string) => {
    await fetch(`/api/boards/${boardId}/sprints/${id}/activate`, { method: 'POST' });
    await refresh();
  };
  const completeSprint = async (id: string) => {
    await fetch(`/api/boards/${boardId}/sprints/${id}/complete`, { method: 'POST' });
    await refresh();
  };

  return { sprints, loading, createSprint, updateSprint, deleteSprint, activateSprint, completeSprint, refresh };
}
