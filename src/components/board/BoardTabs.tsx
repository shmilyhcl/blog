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
    <div className="flex items-center gap-1 px-3 py-2 bg-slate-100 border-b border-slate-200 overflow-x-auto">
      {boards.map(b => (
        <div
          key={b.id}
          className={`group flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer transition-all whitespace-nowrap ${
            activeBoardId === b.id
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
          }`}
          onClick={() => onSelect(b.id)}
        >
          <span>{b.title}</span>
          {boards.length > 1 && (
            <button
              onClick={(e) => handleDelete(e, b)}
              className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-slate-200 rounded text-slate-500 hover:text-red-600"
              title="删除项目"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      ))}

      {adding ? (
        <div className="flex items-center gap-1 px-2 py-1 bg-white rounded-lg border border-slate-200">
          <input
            autoFocus
            placeholder="项目名"
            value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleCreate(); if (e.key === 'Escape') { setAdding(false); setTitle(''); } }}
            className="text-xs px-1 outline-none w-32"
          />
          <select value={agent} onChange={e => setAgent(e.target.value as BoardAgentType)} className="text-xs bg-transparent outline-none">
            <option value="claude-developer">🤖 Dev</option>
            <option value="task-automation">🔍 调研</option>
            <option value="story">📖 小说</option>
          </select>
          <input
            placeholder="工作目录（可选）"
            title="派发 Agent 时使用的项目目录；留空则使用 agent-projects 沙箱"
            value={workingDir}
            onChange={e => setWorkingDir(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleCreate(); if (e.key === 'Escape') { setAdding(false); setTitle(''); setWorkingDir(''); } }}
            className="text-xs px-1 outline-none w-36 font-mono"
          />
          <button onClick={handleCreate} className="text-xs px-1.5 py-0.5 bg-indigo-600 text-white rounded">创建</button>
          <button onClick={() => { setAdding(false); setTitle(''); setWorkingDir(''); }} className="text-xs px-1 text-slate-500">取消</button>
        </div>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="flex items-center gap-1 px-2 py-1.5 text-xs text-slate-500 hover:text-slate-900 hover:bg-white/60 rounded-lg"
        >
          <Plus className="w-3.5 h-3.5" /> 新项目
        </button>
      )}
    </div>
  );
}
