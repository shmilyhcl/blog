import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Board, BoardAgentType } from '../../types';
import { confirmDialog } from '../feedback';

interface Props {
  boards: Board[];
  activeBoardId: string | null;
  onSelect: (id: string) => void;
  onCreate: (input: { title: string; agent_type: BoardAgentType; working_dir?: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export default function BoardTabs({ boards, activeBoardId, onSelect, onCreate, onDelete }: Props) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [agent, setAgent] = useState<BoardAgentType>('claude-developer');
  const [workingDir, setWorkingDir] = useState('');

  const handleCreate = async () => {
    if (!title.trim()) return;
    await onCreate({ title: title.trim(), agent_type: agent, working_dir: workingDir.trim() || undefined });
    setTitle('');
    setWorkingDir('');
    setAdding(false);
  };

  const handleDelete = async (e: React.MouseEvent, b: Board) => {
    e.stopPropagation();
    const ok = await confirmDialog({
      title: '删除项目？',
      message: `「${b.title}」及其中所有卡片将被删除，不可恢复。`,
      danger: true,
      confirmText: '删除',
    });
    if (ok) await onDelete(b.id);
  };

  return (
    <div className="h-9 flex items-center gap-1 px-3 bg-slate-100/80 border-b border-slate-200/90 overflow-x-auto no-scrollbar select-none">
      {boards.map(b => (
        <div
          key={b.id}
          className={`group h-7 flex items-center gap-1.5 px-3 text-xs font-medium rounded-t-md cursor-pointer transition-all whitespace-nowrap border-t border-x ${
            activeBoardId === b.id
              ? 'bg-white text-slate-900 border-slate-200/90 shadow-2xs'
              : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-200/50'
          }`}
          onClick={() => onSelect(b.id)}
        >
          <span className="max-w-[140px] truncate">{b.title}</span>
          {boards.length > 1 && (
            <button
              onClick={(e) => handleDelete(e, b)}
              className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-slate-200 rounded text-slate-400 hover:text-rose-600 transition-opacity"
              title="删除项目"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          )}
        </div>
      ))}

      {adding ? (
        <div className="h-7 flex items-center gap-1.5 px-2 bg-white rounded-md border border-slate-300 shadow-xs">
          <input
            autoFocus
            placeholder="项目名"
            value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleCreate(); if (e.key === 'Escape') { setAdding(false); setTitle(''); } }}
            className="text-xs px-1 outline-none w-28 text-slate-800"
          />
          <select value={agent} onChange={e => setAgent(e.target.value as BoardAgentType)} className="text-xs bg-transparent outline-none text-slate-600">
            <option value="claude-developer">🤖 开发</option>
            <option value="task-automation">🔍 调研</option>
            <option value="story">📖 小说</option>
          </select>
          <input
            placeholder="工作目录 (可选)"
            title="派发 Agent 时使用的项目目录；留空则使用默认沙箱"
            value={workingDir}
            onChange={e => setWorkingDir(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleCreate(); if (e.key === 'Escape') { setAdding(false); setTitle(''); setWorkingDir(''); } }}
            className="text-xs px-1 outline-none w-32 font-mono text-slate-700"
          />
          <button onClick={handleCreate} className="text-[11px] px-2 py-0.5 bg-indigo-600 text-white rounded font-medium hover:bg-indigo-700">创建</button>
          <button onClick={() => { setAdding(false); setTitle(''); setWorkingDir(''); }} className="text-[11px] px-1 text-slate-500 hover:text-slate-800">取消</button>
        </div>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="h-7 flex items-center gap-1 px-2 text-xs text-slate-500 hover:text-slate-900 hover:bg-white/80 rounded-md transition-colors"
          title="创建新项目"
        >
          <Plus className="w-3 h-3" />
          <span>新项目</span>
        </button>
      )}
    </div>
  );
}
