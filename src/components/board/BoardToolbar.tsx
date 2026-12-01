import React, { useState, useRef } from 'react';
import { Plus, Search, X, SlidersHorizontal, RefreshCw, FolderGit, ChevronDown, Archive, Download, Upload, Link2, BellRing } from 'lucide-react';
import type { Board, BoardAgentType } from '../../types';
import { showToast } from '../feedback';

export interface Filter {
  query: string;
  status: string;
  priority: string;
  tags: string;
  source?: string;
  needsActionOnly?: boolean;
}

export const EMPTY_FILTER: Filter = { query: '', status: '', priority: '', tags: '', source: '', needsActionOnly: false };

interface Props {
  board: Board;
  onAddCard: (title?: string) => void;
  onRenameBoard: (title: string) => void;
  onChangeAgent: (agent: BoardAgentType) => void;
  filter?: Filter;
  onFilterChange?: (f: Filter) => void;
  newCardInputRef?: React.Ref<HTMLInputElement>;
  newCardButtonRef?: React.Ref<HTMLButtonElement>;
  searchInputRef?: React.Ref<HTMLInputElement>;
  /** 筛选生效时显示的匹配计数 */
  resultCount?: { shown: number; total: number };
  /** 待审批 / 待验收 / 失败的卡片总数 */
  needsDecisionCount?: number;
  onSyncSources?: () => void;
  isSyncingSources?: boolean;
  lastSyncedText?: string | null;
  larkListenerStatus?: { running: boolean; ready: boolean; eventCount: number; error: string | null; hint: string | null } | null;
  onOpenSources?: () => void;
  sourcesAlert?: { hasError?: boolean; feishuAuthed?: boolean; message?: string | null };
  isImmersive?: boolean;
  onToggleImmersive?: () => void;
  onOpenArchiveTrash?: () => void;
  onImportBoard?: (newBoardId: string) => void;
}

const AGENT_LABELS: Record<BoardAgentType, { emoji: string; name: string }> = {
  'claude-developer': { emoji: '🤖', name: 'Claude 开发助手' },
  'task-automation': { emoji: '🔍', name: '调研爬虫' },
  'story': { emoji: '📖', name: '小说创作' },
};

export default function BoardToolbar({
  board, onAddCard, onRenameBoard, onChangeAgent, filter, onFilterChange,
  newCardInputRef, newCardButtonRef, searchInputRef, resultCount, needsDecisionCount = 0,
  onSyncSources, isSyncingSources, lastSyncedText, larkListenerStatus,
  onOpenSources, sourcesAlert,
  isImmersive, onToggleImmersive, onOpenArchiveTrash, onImportBoard
}: Props) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(board.title);
  const [showFilters, setShowFilters] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/boards/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: parsed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || '导入失败');
      }
      const d = await res.json();
      showToast(`看板已成功恢复导入 (${d.cardsCount ?? 0} 张卡片)`, 'success');
      onImportBoard?.(d.boardId);
    } catch (err: any) {
      showToast(`导入失败: ${err.message}`, 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };
  const localFilter = filter ?? EMPTY_FILTER;
  const setFilter = onFilterChange ?? (() => {});
  const hasFilter = Boolean(localFilter.query || localFilter.status || localFilter.priority || localFilter.tags || localFilter.source || localFilter.needsActionOnly);

  const commitTitle = () => {
    if (titleDraft.trim() && titleDraft !== board.title) {
      onRenameBoard(titleDraft.trim());
    } else {
      setTitleDraft(board.title);
    }
    setIsEditingTitle(false);
  };

  const agentInfo = AGENT_LABELS[board.agent_type];

  return (
    <>
    <div className="h-12 px-4 border-b border-slate-200 bg-white flex items-center justify-between gap-3 text-xs select-none overflow-x-auto no-scrollbar">
      {/* ── Left Section: Project & Developer Workspace ─────────────────── */}
      <div className="flex items-center gap-2 flex-shrink-0">
        {/* Project Title */}
        {isEditingTitle ? (
          <input
            autoFocus
            value={titleDraft}
            onChange={e => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={e => {
              if (e.key === 'Enter') commitTitle();
              if (e.key === 'Escape') { setTitleDraft(board.title); setIsEditingTitle(false); }
            }}
            className="h-8 text-sm font-semibold bg-transparent border-b-2 border-indigo-500 outline-none px-1 text-slate-900"
          />
        ) : (
          <h2
            onClick={() => setIsEditingTitle(true)}
            className="h-8 flex items-center text-sm font-bold text-slate-900 cursor-text hover:bg-slate-100 px-2 rounded-lg transition-colors"
            title="点击修改项目名称"
          >
            {board.title}
          </h2>
        )}

        {/* Agent Selector Badge */}
        <div className="h-8 flex items-center gap-1.5 px-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-700">
          <span className="text-xs">{agentInfo.emoji}</span>
          <select
            value={board.agent_type}
            onChange={e => onChangeAgent(e.target.value as BoardAgentType)}
            className="bg-transparent outline-none cursor-pointer text-xs font-medium text-slate-700"
          >
            <option value="claude-developer">Claude 开发助手</option>
            <option value="task-automation">调研爬虫</option>
            <option value="story">小说创作</option>
          </select>
        </div>

        {/* Optional working directory badge if bound */}
        {board.working_dir && (
          <span
            className="hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono text-slate-500 bg-slate-100 max-w-[180px] truncate"
            title={`关联本地代码仓库: ${board.working_dir}`}
          >
            <FolderGit className="w-3 h-3 text-slate-400 flex-shrink-0" />
            <span className="truncate">{board.working_dir.split('/').filter(Boolean).pop()}</span>
          </span>
        )}
      </div>

      {/* ── Center Section: Quick Search ───────────────────────────────── */}
      <div className="flex-1 max-w-xs mx-2 flex items-center">
        <div className="w-full h-8 flex items-center gap-1.5 px-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus-within:bg-white focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
          <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
          <input
            ref={searchInputRef}
            data-board-search
            placeholder="搜索卡片… (/)"
            value={localFilter.query}
            onChange={e => setFilter({ ...localFilter, query: e.target.value })}
            className="w-full text-xs bg-transparent outline-none text-slate-800 placeholder-slate-400"
          />
          {localFilter.query ? (
            <button
              onClick={() => setFilter({ ...localFilter, query: '' })}
              className="text-slate-400 hover:text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden sm:inline-block text-[10px] text-slate-400 bg-slate-200/60 px-1.5 py-0.2 rounded font-mono">
              /
            </kbd>
          )}
        </div>
        {hasFilter && resultCount && (
          <span
            className="ml-1.5 h-6 flex items-center text-[11px] text-indigo-700 bg-indigo-50 px-2 rounded-full font-medium whitespace-nowrap flex-shrink-0"
            title={`当前显示 ${resultCount.shown} / 共 ${resultCount.total} 张卡片`}
          >
            {resultCount.shown}/{resultCount.total}
          </span>
        )}
      </div>

      {/* ── Right Section: Sync, Views & Actions ───────────────────────── */}
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {/* Feishu & Data Sources binding button / status */}
        {onOpenSources && (
          <button
            onClick={onOpenSources}
            className={`h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border font-medium text-xs whitespace-nowrap cursor-pointer transition-all ${
              sourcesAlert?.hasError
                ? 'border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 shadow-xs'
                : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-xs'
            }`}
            title={sourcesAlert?.hasError ? `${sourcesAlert.message || '飞书未绑定或凭证过期'} - 点击重新绑定` : '管理外部数据源与飞书绑定'}
          >
            <Link2 className={`w-3.5 h-3.5 ${sourcesAlert?.hasError ? 'text-amber-600' : 'text-emerald-600'}`} />
            {sourcesAlert?.hasError ? (
              <span className="flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                <span>飞书未绑定/已过期</span>
                <span className="underline ml-0.5 text-amber-700">重新绑定</span>
              </span>
            ) : (
              <span>数据源 / 飞书</span>
            )}
          </button>
        )}

        {/* Sync Tasks */}
        <button
          onClick={() => onSyncSources?.()}
          disabled={isSyncingSources}
          className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50 transition-colors font-medium shadow-xs whitespace-nowrap"
          title="从飞书等已配置数据源同步最新任务"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-blue-600 ${isSyncingSources ? 'animate-spin' : ''}`} />
          <span>同步任务</span>
          {larkListenerStatus?.running && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" title="飞书实时事件监听在线" />
          )}
        </button>

        {/* Archive & Trash */}
        {onOpenArchiveTrash && (
          <button
            onClick={onOpenArchiveTrash}
            className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors font-medium shadow-xs whitespace-nowrap cursor-pointer"
            title="查看已归档卡片与回收站"
          >
            <Archive className="w-3.5 h-3.5 text-slate-500" />
            <span className="hidden md:inline">归档/回收站</span>
          </button>
        )}

        {/* Export Board */}
        <button
          onClick={() => {
            window.open(`/api/boards/${board.id}/export`, '_blank');
          }}
          className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors font-medium shadow-xs whitespace-nowrap cursor-pointer"
          title="导出看板完整备份 (JSON)"
        >
          <Download className="w-3.5 h-3.5 text-slate-500" />
          <span className="hidden md:inline">导出</span>
        </button>

        {/* Import Board */}
        <input
          type="file"
          ref={fileInputRef}
          accept=".json"
          onChange={handleImportFile}
          className="hidden"
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors font-medium shadow-xs whitespace-nowrap cursor-pointer"
          title="从备份 JSON 文件恢复/导入看板"
        >
          <Upload className="w-3.5 h-3.5 text-slate-500" />
          <span className="hidden md:inline">导入</span>
        </button>

        {/* Needs Decision Quick Filter */}
        <button
          type="button"
          onClick={() => setFilter({ ...localFilter, needsActionOnly: !localFilter.needsActionOnly })}
          className={`h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border transition-all font-medium whitespace-nowrap shadow-xs cursor-pointer ${
            localFilter.needsActionOnly
              ? 'border-amber-500 bg-amber-500 text-white shadow-amber-200'
              : needsDecisionCount > 0
              ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }`}
          title="仅看需要你审批、验收或处理的卡片（待审批 / 待验收 / 失败 / 待澄清）"
        >
          <BellRing className={`w-3.5 h-3.5 ${needsDecisionCount > 0 && !localFilter.needsActionOnly ? 'text-amber-600 animate-pulse' : ''}`} />
          <span className="hidden lg:inline">待我决策</span>
          <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
            localFilter.needsActionOnly
              ? 'bg-white/25 text-white'
              : needsDecisionCount > 0
              ? 'bg-amber-200/80 text-amber-900'
              : 'bg-slate-100 text-slate-500'
          }`}>
            {needsDecisionCount}
          </span>
        </button>

        {/* Filter Toggle */}
        <button
          onClick={() => setShowFilters(v => !v)}
          className={`h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border transition-all font-medium whitespace-nowrap shadow-xs cursor-pointer ${
            showFilters || hasFilter
              ? 'border-indigo-400 text-indigo-700 bg-indigo-50'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
          title="展开高级筛选选项"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>筛选</span>
          {hasFilter && <span className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
        </button>

        {/* Primary Action: Add Card */}
        <button
          ref={newCardButtonRef}
          type="button"
          onClick={() => onAddCard()}
          className="h-8 inline-flex items-center gap-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium shadow-xs transition-colors whitespace-nowrap cursor-pointer"
          title="新建卡片 (快捷键: N，点击即建，内容区可直接改名)"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新卡片</span>
          <kbd className="hidden sm:inline-block text-[9px] text-indigo-200 bg-indigo-500/60 px-1 py-0.2 rounded font-mono">N</kbd>
        </button>

        {/* Restore Header Button when in Immersive Mode (in-flow, never overlaps) */}
        {isImmersive && onToggleImmersive && (
          <button
            type="button"
            onClick={onToggleImmersive}
            className="h-8 inline-flex items-center gap-1 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-lg border border-slate-200 transition-colors whitespace-nowrap cursor-pointer shadow-xs"
            title="展开全局顶部导航 (快捷键: Z)"
          >
            <ChevronDown className="w-3.5 h-3.5 text-indigo-600" />
            <span>展开菜单</span>
            <kbd className="hidden lg:inline-block text-[9px] text-slate-400 bg-slate-200 px-1 py-0.2 rounded font-mono">Z</kbd>
          </button>
        )}
      </div>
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
          <span className="text-slate-500">来源</span>
          <select
            value={localFilter.source || ''}
            onChange={e => setFilter({ ...localFilter, source: e.target.value })}
            className="border border-slate-300 rounded px-1.5 py-0.5 text-xs bg-white"
          >
            <option value="">全部来源</option>
            <option value="external">仅外部任务 (飞书等)</option>
            <option value="feishu">飞书任务 (feishu)</option>
            <option value="local">仅看板自建/本地</option>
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
