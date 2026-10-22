import { useState, useEffect, useCallback } from 'react';
import type { Board, BoardAgentType } from '../../../types';

interface UseBoardsReturn {
  boards: Board[];
  activeBoard: Board | null;
  activeBoardId: string | null;
  setActiveBoardId: (id: string | null) => void;
  createBoard: (input: { title: string; agent_type: BoardAgentType; description?: string; working_dir?: string }) => Promise<Board>;
  updateBoard: (id: string, patch: { title?: string; description?: string; agent_type?: BoardAgentType; working_dir?: string | null; layout_mode?: 'free' | 'columns' }) => Promise<Board>;
  deleteBoard: (id: string) => Promise<void>;
  reorderBoards: (ids: string[]) => Promise<void>;
  refresh: () => Promise<void>;
  loading: boolean;
}

const safeJson = async (res: Response) => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

export function useBoards(): UseBoardsReturn {
  const [boards, setBoards] = useState<Board[]>([]);
  const [activeBoardId, setActiveBoardIdRaw] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/boards');
      const data = await safeJson(res);
      const list: Board[] = data.boards || [];
      setBoards(list);
      setActiveBoardIdRaw(prev => {
        // First priority: check location.hash for a specific board ID
        const hashMatch = window.location.hash.match(/^#board-([a-zA-Z0-9_-]+)$/);
        const hashBoardId = hashMatch ? hashMatch[1] : null;
        if (hashBoardId && list.some(b => b.id === hashBoardId)) {
          return hashBoardId;
        }
        // Second priority: keep current active if still valid
        if (prev && list.some(b => b.id === prev)) return prev;
        // Fallback: first available board
        return list[0]?.id || null;
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Synchronize active board when user navigates via browser history or hash
  useEffect(() => {
    const handleHash = () => {
      const match = window.location.hash.match(/^#board-([a-zA-Z0-9_-]+)$/);
      if (match && boards.some(b => b.id === match[1])) {
        setActiveBoardIdRaw(match[1]);
      }
    };
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, [boards]);

  const setActiveBoardId = useCallback((id: string | null) => {
    setActiveBoardIdRaw(id);
    if (id) {
      window.history.replaceState(null, '', `#board-${id}`);
    } else {
      window.history.replaceState(null, '', '#board');
    }
  }, []);

  const createBoard: UseBoardsReturn['createBoard'] = async (input) => {
    const res = await fetch('/api/boards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    const data = await safeJson(res);
    await refresh();
    return data.board;
  };

  const updateBoard: UseBoardsReturn['updateBoard'] = async (id, patch) => {
    const res = await fetch(`/api/boards/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
    const data = await safeJson(res);
    await refresh();
    return data.board;
  };

  const deleteBoard: UseBoardsReturn['deleteBoard'] = async (id) => {
    await fetch(`/api/boards/${id}`, { method: 'DELETE' });
    await refresh();
  };

  const reorderBoards: UseBoardsReturn['reorderBoards'] = async (ids) => {
    await fetch('/api/boards/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    await refresh();
  };

  const activeBoard = boards.find(b => b.id === activeBoardId) || null;

  return {
    boards, activeBoard, activeBoardId, setActiveBoardId,
    createBoard, updateBoard, deleteBoard, reorderBoards, refresh, loading
  };
}
