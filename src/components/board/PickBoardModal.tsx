import { useState, useEffect } from 'react';
import type { Board, Sprint } from '../../types';

interface Props {
  onClose: () => void;
  onPick: (boardId: string, sprintId: string | null) => Promise<void>;
}

export default function PickBoardModal({ onClose, onPick }: Props) {
  const [boards, setBoards] = useState<Board[]>([]);
  const [sprints, setSprints] = useState<Sprint[]>([]);
  const [boardId, setBoardId] = useState<string>('');
  const [sprintId, setSprintId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetch('/api/boards').then(r => r.json()).then(d => {
      setBoards(d.boards);
      if (d.boards[0]) setBoardId(d.boards[0].id);
    });
  }, []);

  useEffect(() => {
    if (!boardId) return;
    fetch(`/api/boards/${boardId}/sprints`).then(r => r.json()).then(d => {
      setSprints(d.sprints);
      setSprintId('');
    });
  }, [boardId]);

  const handlePick = async () => {
    if (!boardId) return;
    setSubmitting(true);
    try {
      await onPick(boardId, sprintId || null);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-xl w-96 max-w-[90vw]" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="font-semibold text-slate-900">推送到看板</h3>
        </div>
        <div className="p-4 flex flex-col gap-3">
          <div>
            <label className="text-xs text-slate-500">项目</label>
            <select
              value={boardId} onChange={e => setBoardId(e.target.value)}
              className="mt-1 w-full text-sm border border-slate-300 rounded px-2 py-1.5"
            >
              {boards.map(b => (
                <option key={b.id} value={b.id}>{b.title}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-slate-500">Sprint（可空）</label>
            <select
              value={sprintId} onChange={e => setSprintId(e.target.value)}
              className="mt-1 w-full text-sm border border-slate-300 rounded px-2 py-1.5"
            >
              <option value="">Backlog</option>
              {sprints.map(s => (
                <option key={s.id} value={s.id}>{s.title || '未命名'}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="px-4 py-3 border-t border-slate-200 flex justify-end gap-2">
          <button onClick={onClose} className="text-sm px-3 py-1.5 border border-slate-300 rounded hover:bg-slate-50">取消</button>
          <button
            onClick={handlePick}
            disabled={!boardId || submitting}
            className="text-sm px-3 py-1.5 bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-50"
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
