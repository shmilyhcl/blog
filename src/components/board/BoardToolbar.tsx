import React, { useState } from 'react';
import { Plus, LayoutGrid } from 'lucide-react';
import type { Board, BoardAgentType } from '../../types';

interface Props {
  board: Board;
  onAddCard: (title: string) => void;
  onRenameBoard: (title: string) => void;
  onChangeAgent: (agent: BoardAgentType) => void;
}

const AGENT_LABELS: Record<BoardAgentType, { emoji: string; name: string }> = {
  'claude-developer': { emoji: '🤖', name: 'Claude 开发助手' },
  'task-automation': { emoji: '🔍', name: '调研爬虫' },
  'story': { emoji: '📖', name: '小说创作' },
};

export default function BoardToolbar({ board, onAddCard, onRenameBoard, onChangeAgent }: Props) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(board.title);
  const [showNewCard, setShowNewCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');

  const commitTitle = () => {
    if (titleDraft.trim() && titleDraft !== board.title) {
      onRenameBoard(titleDraft.trim());
    } else {
      setTitleDraft(board.title);
    }
    setIsEditingTitle(false);
  };

  const handleAddCard = () => {
    if (!newCardTitle.trim()) return;
    onAddCard(newCardTitle.trim());
    setNewCardTitle('');
    setShowNewCard(false);
  };

  const agentInfo = AGENT_LABELS[board.agent_type];

  return (
    <div className="flex items-center gap-3 px-4 py-2 border-b border-slate-200 bg-white">
      {isEditingTitle ? (
        <input
          autoFocus
          value={titleDraft}
          onChange={e => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={e => { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') { setTitleDraft(board.title); setIsEditingTitle(false); } }}
          className="text-base font-semibold bg-transparent border-b border-indigo-400 outline-none px-1"
        />
      ) : (
        <h2
          onClick={() => setIsEditingTitle(true)}
          className="text-base font-semibold text-slate-900 cursor-text hover:bg-slate-50 px-1 rounded"
          title="点击编辑"
        >
          {board.title}
        </h2>
      )}

      <div className="flex items-center gap-1.5 px-2 py-1 bg-slate-100 rounded text-xs text-slate-600">
        <span>{agentInfo.emoji}</span>
        <select
          value={board.agent_type}
          onChange={e => onChangeAgent(e.target.value as BoardAgentType)}
          className="bg-transparent outline-none cursor-pointer text-xs"
        >
          <option value="claude-developer">🤖 Claude 开发助手</option>
          <option value="task-automation">🔍 调研爬虫</option>
          <option value="story">📖 小说创作</option>
        </select>
      </div>

      <div className="flex-1" />

      {showNewCard ? (
        <div className="flex items-center gap-1">
          <input
            autoFocus
            placeholder="卡片标题"
            value={newCardTitle}
            onChange={e => setNewCardTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleAddCard(); if (e.key === 'Escape') { setShowNewCard(false); setNewCardTitle(''); } }}
            onBlur={() => { if (!newCardTitle.trim()) setShowNewCard(false); }}
            className="text-sm px-2 py-1 border border-slate-300 rounded focus:outline-none focus:border-indigo-400"
          />
          <button
            onClick={handleAddCard}
            className="text-sm px-2 py-1 bg-indigo-600 text-white rounded hover:bg-indigo-700"
          >
            添加
          </button>
        </div>
      ) : (
        <button
          onClick={() => setShowNewCard(true)}
          className="flex items-center gap-1 text-sm px-2 py-1 bg-indigo-600 text-white rounded hover:bg-indigo-700"
        >
          <Plus className="w-3.5 h-3.5" /> 新卡片
        </button>
      )}
    </div>
  );
}
