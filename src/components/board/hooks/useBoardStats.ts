import { useState, useEffect, useCallback } from 'react';
import type { BoardStats } from '../../../types';

export function useBoardStats(boardId: string | null) {
  const [stats, setStats] = useState<BoardStats | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!boardId) { setStats(null); return; }
    setLoading(true);
    try {
      const r = await fetch(`/api/boards/${boardId}/stats`);
      if (r.ok) {
        const data = await r.json();
        setStats(data.stats);
      }
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => { refresh(); }, [refresh]);

  return { stats, loading, refresh };
}
