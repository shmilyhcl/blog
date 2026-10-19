import React, { useState } from 'react';
import { Plus, Search, X, SlidersHorizontal, Link2, LayoutGrid, Columns3, RefreshCw, FolderGit, Maximize2, Minimize2, Terminal, Globe, Rocket } from 'lucide-react';
import type { Board, BoardAgentType } from '../../types';
import type { DevServerStatus } from './DevServerModal';

export interface Filter {
  query: string;
  status: string;
  priority: string;
  tags: string;
  source?: string;
}

export const EMPTY_FILTER: Filter = { query: '', status: '', priority: '', tags: '', source: '' };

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
  onSyncSources?: () => void;
  isSyncingSources?: boolean;
  lastSyncedText?: string | null;
  larkListenerStatus?: { running: boolean; ready: boolean; eventCount: number; error: string | null; hint: string | null } | null;
  layoutMode?: 'free' | 'columns';
  onToggleLayoutMode?: (mode: 'free' | 'columns') => void;
  onOpenRepo?: () => void;
  isImmersive?: boolean;
  onToggleImmersive?: () => void;
  onOpenDevServer?: () => void;
  devServerStatus?: DevServerStatus | null;
  onOpenWebview?: () => void;
  onOpenReleaseApproval?: () => void;
}

const AGENT_LABELS: Record<BoardAgentType, { emoji: string; name: string }> = {
  'claude-developer': { emoji: '🤖', name: 'Claude 开发助手' },
  'task-automation': { emoji: '🔍', name: '调研爬虫' },
  'story': { emoji: '📖', name: '小说创作' },
};

export default function BoardToolbar({
  board, onAddCard, onRenameBoard, onChangeAgent, filter, onFilterChange,
  newCardInputRef, newCardButtonRef, searchInputRef, resultCount, onOpenSources,
  onSyncSources, isSyncingSources, lastSyncedText, larkListenerStatus, layoutMode = 'free', onToggleLayoutMode,
  onOpenRepo, isImmersive, onToggleImmersive, onOpenDevServer, devServerStatus, onOpenWebview, onOpenReleaseApproval
}: Props) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(board.title);
  const [showNewCard, setShowNewCard] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const localFilter = filter ?? EMPTY_FILTER;
  const setFilter = onFilterChange ?? (() => {});
  const hasFilter = Boolean(localFilter.query || localFilter.status || localFilter.priority || localFilter.tags || localFilter.source);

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

        <div className="h-4 w-px bg-slate-200 mx-1 flex-shrink-0" />

        {/* Dev Tools Group (Repo, Dev Server, Webview Preview, Release Approval) */}
        <div className="flex items-center gap-1 bg-slate-50/80 p-0.5 rounded-lg border border-slate-200/80">
          {/* Associated Git Repo */}
          <button
            type="button"
            onClick={() => onOpenRepo?.()}
            className="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md hover:bg-white hover:shadow-xs text-slate-700 hover:text-slate-900 transition-all cursor-pointer whitespace-nowrap"
            title={`关联本地代码仓库 (G)：${board.working_dir || '未设置 (点击关联)'}`}
          >
            <FolderGit className="w-3.5 h-3.5 text-indigo-600" />
            <span className="font-mono max-w-[120px] truncate font-medium">
              {board.working_dir ? board.working_dir.split('/').filter(Boolean).pop() : '关联本地代码'}
            </span>
            <kbd className="hidden lg:inline-block text-[9px] text-slate-400 bg-slate-200/60 px-1 py-0.2 rounded font-mono">G</kbd>
          </button>

          {/* Dev Server Console */}
          {onOpenDevServer && (
            <button
              type="button"
              onClick={onOpenDevServer}
              className={`h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md transition-all cursor-pointer whitespace-nowrap font-medium ${
                devServerStatus?.status === 'running'
                  ? 'bg-emerald-50 text-emerald-700 shadow-xs'
                  : devServerStatus?.status === 'starting'
                  ? 'bg-amber-50 text-amber-700 shadow-xs'
                  : devServerStatus?.status === 'crashed'
                  ? 'bg-rose-50 text-rose-700 shadow-xs'
                  : 'text-slate-600 hover:bg-white hover:text-slate-900 hover:shadow-xs'
              }`}
              title="本地服务控制台 (D)"
            >
              {devServerStatus?.status === 'running' ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <Terminal className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{devServerStatus.port ? `:${devServerStatus.port}` : '运行中'}</span>
                </>
              ) : devServerStatus?.status === 'starting' ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                  <Terminal className="w-3.5 h-3.5 text-amber-600" />
                  <span>启动中…</span>
                </>
              ) : (
                <>
                  <Terminal className="w-3.5 h-3.5 text-slate-500" />
                  <span>本地服务</span>
                </>
              )}
              <kbd className="hidden lg:inline-block text-[9px] text-slate-400 bg-slate-200/60 px-1 py-0.2 rounded font-mono">D</kbd>
            </button>
          )}

          {/* Webview Live Preview */}
          {onOpenWebview && (
            <button
              type="button"
              onClick={onOpenWebview}
              className={`h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md transition-all cursor-pointer whitespace-nowrap font-medium ${
                devServerStatus?.status === 'running'
                  ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 shadow-xs'
                  : 'text-slate-600 hover:bg-white hover:text-slate-900 hover:shadow-xs'
              }`}
              title="网页实时预览面板 (P)"
            >
              <Globe className="w-3.5 h-3.5 text-indigo-600" />
              <span>网页预览</span>
              <kbd className="hidden lg:inline-block text-[9px] text-slate-400 bg-slate-200/60 px-1 py-0.2 rounded font-mono">P</kbd>
            </button>
          )}

          {/* Release Approval */}
          {onOpenReleaseApproval && (
            <button
              type="button"
              onClick={onOpenReleaseApproval}
              className="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md text-purple-700 hover:bg-white hover:shadow-xs transition-all cursor-pointer whitespace-nowrap font-medium"
              title="发起飞书发版与上线审批流 (R)"
            >
              <Rocket className="w-3.5 h-3.5 text-purple-600" />
              <span>发版审批</span>
              <kbd className="hidden lg:inline-block text-[9px] text-purple-400 bg-purple-100/60 px-1 py-0.2 rounded font-mono">R</kbd>
            </button>
          )}
        </div>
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

        {/* Data Sources */}
        <button
          onClick={() => onOpenSources?.()}
          className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors font-medium shadow-xs whitespace-nowrap"
          title="管理外部任务数据源 (E)"
        >
          <Link2 className="w-3.5 h-3.5 text-slate-500" />
          <span>数据源</span>
          <kbd className="hidden lg:inline-block text-[9px] text-slate-400 bg-slate-200/60 px-1 py-0.2 rounded font-mono">E</kbd>
        </button>

        {/* Filter Toggle */}
        <button
          onClick={() => setShowFilters(v => !v)}
          className={`h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border transition-all font-medium whitespace-nowrap shadow-xs ${
            showFilters || hasFilter
              ? 'border-indigo-400 text-indigo-700 bg-indigo-50'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
          title="展开高级筛选选项"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>筛选</span>
        </button>

        {/* View Mode Segmented Control: Columns vs Free Canvas */}
        <div className="h-8 p-0.5 bg-slate-100 rounded-lg flex items-center border border-slate-200">
          <button
            type="button"
            onClick={() => onToggleLayoutMode?.('columns')}
            className={`h-7 inline-flex items-center gap-1 px-2.5 rounded-md transition-all text-xs whitespace-nowrap ${
              layoutMode === 'columns'
                ? 'bg-white text-indigo-700 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="切换为分栏看板视图 (V)"
          >
            <Columns3 className="w-3.5 h-3.5" />
            <span>分栏</span>
          </button>
          <button
            type="button"
            onClick={() => onToggleLayoutMode?.('free')}
            className={`h-7 inline-flex items-center gap-1 px-2.5 rounded-md transition-all text-xs whitespace-nowrap ${
              layoutMode !== 'columns'
                ? 'bg-white text-indigo-700 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="切换为自由画布网格视图 (V)"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>画布</span>
          </button>
        </div>

        {/* Immersive Mode */}
        {onToggleImmersive && (
          <button
            type="button"
            onClick={onToggleImmersive}
            className={`h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border transition-all cursor-pointer shadow-xs whitespace-nowrap font-medium ${
              isImmersive
                ? 'bg-indigo-50 border-indigo-400 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
            title={isImmersive ? '退出沉浸模式 (Z)' : '进入沉浸全屏看板 (Z)'}
          >
            {isImmersive ? <Minimize2 className="w-3.5 h-3.5 text-indigo-600" /> : <Maximize2 className="w-3.5 h-3.5 text-slate-500" />}
            <span>{isImmersive ? '还原' : '沉浸'}</span>
            <kbd className="hidden lg:inline-block text-[9px] text-slate-400 bg-slate-200/60 px-1 py-0.2 rounded font-mono">Z</kbd>
          </button>
        )}

        {/* Primary Action: Add Card */}
        {showNewCard ? (
          <div className="h-8 flex items-center gap-1 bg-white border border-indigo-400 rounded-lg px-2 shadow-xs">
            <input
              ref={newCardInputRef}
              data-board-new-card
              autoFocus
              placeholder="卡片标题…"
              value={newCardTitle}
              onChange={e => setNewCardTitle(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleAddCard();
                if (e.key === 'Escape') { setShowNewCard(false); setNewCardTitle(''); }
              }}
              onBlur={() => { if (!newCardTitle.trim()) setShowNewCard(false); }}
              className="text-xs bg-transparent outline-none w-32 text-slate-800"
            />
            <button
              onClick={handleAddCard}
              className="h-6 px-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-[11px] font-medium"
            >
              添加
            </button>
          </div>
        ) : (
          <button
            ref={newCardButtonRef}
            onClick={() => setShowNewCard(true)}
            className="h-8 inline-flex items-center gap-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium shadow-xs transition-colors whitespace-nowrap cursor-pointer"
            title="新建卡片 (快捷键: N)"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新卡片</span>
            <kbd className="hidden sm:inline-block text-[9px] text-indigo-200 bg-indigo-500/60 px-1 py-0.2 rounded font-mono">N</kbd>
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
