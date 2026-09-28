import React, { useState } from 'react';
import { Plus, Search, X, SlidersHorizontal, Link2 } from 'lucide-react';
import type { Board, BoardAgentType } from '../../types';

export interface Filter {
  query: string;
  status: string;
  priority: string;
  tags: string;
}

export const EMPTY_FILTER: Filter = { query: '', status: '', priority: '', tags: '' };

interface Props {
  board: Board;
  onAddCard: (title: string) => void;
  onRenameBoard: (title: string) => void;
  onChangeAgent: (agent: BoardAgentType) => void;
  filter?: Filter;
  onFilterChange?: (f: Filter) => void;
  newCardInputRef?: React.Ref<HTMLInputElement>;
  newCardButtonRef?: React.Ref<HTMLButtonElement>;
  searchInputRef?: React.Ref<HTMLInputElement>;
  /** 筛选生效时显示的匹配计数 */
  resultCount?: { shown: number; total: number };
  onOpenSources?: () => void;
}

const AGENT_LABELS: Record<BoardAgentType, { emoji: string; name: string }> = {
  'claude-developer': { emoji: '🤖', name: 'Claude 开发助手' },
  'task-automation': { emoji: '🔍', name: '调研爬虫' },
  'story': { emoji: '📖', name: '小说创作' },
};

export default function BoardToolbar({ board, onAddCard, onRenameBoard, onChangeAgent, filter, onFilterChange, newCardInputRef, newCardButtonRef, searchInputRef, resultCount, onOpenSources }: Props) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(board.title);
  const [showNewCard, setShowNewCard] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const localFilter = filter ?? EMPTY_FILTER;
  const setFilter = onFilterChange ?? (() => {});
  const hasFilter = Boolean(localFilter.query || localFilter.status || localFilter.priority || localFilter.tags);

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
    // Keep the input open + focused so several cards can be added in a row;
    // Esc or clicking elsewhere (empty) dismisses it.
    setNewCardTitle('');
    (newCardInputRef as React.RefObject<HTMLInputElement>).current?.focus();
  };

  const agentInfo = AGENT_LABELS[board.agent_type];

  return (
    <>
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

      {/* 搜索 + 筛选切换 */}
      <div className="flex items-center gap-1">
        <div className="flex items-center gap-1 border border-slate-300 rounded px-2 py-1 bg-white focus-within:border-indigo-400">
          <Search className="w-3.5 h-3.5 text-slate-400" />
          <input
            ref={searchInputRef}
            data-board-search
            placeholder="搜索标题… (/)"
            value={localFilter.query}
            onChange={e => setFilter({ ...localFilter, query: e.target.value })}
            className="text-sm bg-transparent outline-none w-40"
          />
          {localFilter.query && (
            <button
              onClick={() => setFilter({ ...localFilter, query: '' })}
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        {hasFilter && resultCount && (
          <span
            className="text-xs text-slate-500 bg-slate-100 rounded px-1.5 py-1 whitespace-nowrap"
            title={`共 ${resultCount.total} 张卡片`}
          >
            {resultCount.shown}/{resultCount.total}
          </span>
        )}
        <button
          onClick={() => onOpenSources?.()}
          className="flex items-center gap-1 text-xs px-2 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50"
          title="管理外部任务数据源（飞书 CLI / 本地记忆），导入待办为卡片"
        >
          <Link2 className="w-3.5 h-3.5" /> 数据源
        </button>
        <button
          onClick={() => setShowFilters(v => !v)}
          className={`flex items-center gap-1 text-xs px-2 py-1.5 rounded border ${
            showFilters || hasFilter ? 'border-indigo-400 text-indigo-700 bg-indigo-50' : 'border-slate-300 text-slate-600 hover:bg-slate-50'
          }`}
          title="筛选"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" /> 筛选
        </button>
      </div>

      {showNewCard ? (
        <div className="flex items-center gap-1">
          <input
            ref={newCardInputRef}
            data-board-new-card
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
          ref={newCardButtonRef}
          onClick={() => setShowNewCard(true)}
          className="flex items-center gap-1 text-sm px-2 py-1 bg-indigo-600 text-white rounded hover:bg-indigo-700"
          title="新建卡片 (n)"
        >
          <Plus className="w-3.5 h-3.5" /> 新卡片
        </button>
      )}
    </div>

    {/* 筛选行 */}
    {showFilters && (
      <div className="flex items-center gap-3 px-4 py-2 border-t border-slate-200 bg-slate-50 text-xs">
        <label className="flex items-center gap-1">
          <span className="text-slate-500">状态</span>
          <select
            value={localFilter.status}
            onChange={e => setFilter({ ...localFilter, status: e.target.value })}
            className="border border-slate-300 rounded px-1.5 py-0.5 text-xs bg-white"
          >
            <option value="">全部</option>
            <option value="backlog">backlog</option>
            <option value="todo">todo</option>
            <option value="in_progress">in_progress</option>
            <option value="review">review</option>
            <option value="done">done</option>
          </select>
        </label>
        <label className="flex items-center gap-1">
          <span className="text-slate-500">优先级</span>
          <select
            value={localFilter.priority}
            onChange={e => setFilter({ ...localFilter, priority: e.target.value })}
            className="border border-slate-300 rounded px-1.5 py-0.5 text-xs bg-white"
          >
            <option value="">全部</option>
            <option value="0">0 - 无</option>
            <option value="1">1 - 低</option>
            <option value="2">2 - 中</option>
            <option value="3">3 - 高</option>
            <option value="4">4 - 紧急</option>
          </select>
        </label>
        <label className="flex items-center gap-1">
          <span className="text-slate-500">标签</span>
          <input
            value={localFilter.tags}
            onChange={e => setFilter({ ...localFilter, tags: e.target.value })}
            placeholder="逗号分隔，任一匹配"
            className="border border-slate-300 rounded px-1.5 py-0.5 text-xs bg-white w-40"
          />
        </label>
        {hasFilter && (
          <button
            onClick={() => setFilter(EMPTY_FILTER)}
            className="text-rose-600 hover:text-rose-700 flex items-center gap-1"
          >
            <X className="w-3 h-3" /> 清除
          </button>
        )}
      </div>
    )}
    </>
  );
}
