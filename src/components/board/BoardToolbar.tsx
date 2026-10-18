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

      {/* 关联本地代码仓库 */}
      <button
        type="button"
        onClick={() => onOpenRepo?.()}
        className="flex items-center gap-1.5 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded text-xs text-slate-700 transition-colors cursor-pointer group shadow-xs"
        title={`关联本地代码仓库：${board.working_dir || '未设置 (点击关联)'}`}
      >
        <FolderGit className="w-3.5 h-3.5 text-indigo-600 group-hover:scale-110 transition-transform" />
        <span className="font-mono max-w-[140px] truncate font-medium">
          {board.working_dir ? board.working_dir.split('/').filter(Boolean).pop() : '关联本地代码'}
        </span>
      </button>

      {/* 本地开发服务管理 */}
      {onOpenDevServer && (
        <button
          type="button"
          onClick={onOpenDevServer}
          className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-all cursor-pointer shadow-xs ${
            devServerStatus?.status === 'running'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-medium'
              : devServerStatus?.status === 'starting'
              ? 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100 font-medium'
              : devServerStatus?.status === 'crashed'
              ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
          }`}
          title="本地服务运行控制台 (Dev Server / 端口监听 / 实时日志)"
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
              <span>启动中...</span>
            </>
          ) : (
            <>
              <Terminal className="w-3.5 h-3.5 text-slate-500" />
              <span>本地服务</span>
            </>
          )}
        </button>
      )}

      {/* 实时网页预览 */}
      {onOpenWebview && (
        <button
          type="button"
          onClick={onOpenWebview}
          className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-all cursor-pointer shadow-xs ${
            devServerStatus?.status === 'running'
              ? 'border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-medium'
              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
          }`}
          title="内置 Webview 实时网页预览面板"
        >
          <Globe className="w-3.5 h-3.5 text-indigo-600" />
          <span>网页预览</span>
        </button>
      )}

      {/* 飞书上线/发版审批流 */}
      {onOpenReleaseApproval && (
        <button
          type="button"
          onClick={onOpenReleaseApproval}
          className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-purple-300 bg-purple-50 hover:bg-purple-100 text-purple-700 transition-all cursor-pointer shadow-xs font-medium"
          title="发起飞书发版与上线审批流"
        >
          <Rocket className="w-3.5 h-3.5 text-purple-600" />
          <span>发版审批</span>
        </button>
      )}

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
          onClick={() => onSyncSources?.()}
          disabled={isSyncingSources}
          className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50 transition-colors font-medium shadow-sm"
          title="从飞书等已配置数据源同步最新任务到看板"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncingSources ? 'animate-spin' : ''}`} />
          <span>同步任务</span>
          {lastSyncedText && (
            <span className="hidden xl:inline text-[10px] text-blue-500 font-normal ml-0.5">({lastSyncedText})</span>
          )}
        </button>

        {larkListenerStatus && (
          larkListenerStatus.running ? (
            <button
              type="button"
              onClick={() => onOpenSources?.()}
              className="hidden lg:flex items-center gap-1.5 text-xs px-2 py-1.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-colors font-medium"
              title={`飞书实时监听已就绪 (已接收 ${larkListenerStatus.eventCount} 条事件)`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>飞书推送在线</span>
            </button>
          ) : (
            larkListenerStatus.error ? (
              <button
                type="button"
                onClick={() => onOpenSources?.()}
                className="hidden lg:flex items-center gap-1.5 text-xs px-2 py-1.5 rounded border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 transition-colors"
                title={`飞书监听待配置：${larkListenerStatus.error}`}
              >
                <span className="w-2 h-2 rounded-full bg-amber-500" />
                <span>飞书事件需开通</span>
              </button>
            ) : null
          )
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

        {/* 视图模式切换：分栏看板 vs 自由画布 */}
        <div className="flex items-center bg-slate-100 rounded p-0.5 border border-slate-200">
          <button
            type="button"
            onClick={() => onToggleLayoutMode?.('columns')}
            className={`flex items-center gap-1 text-xs px-2 py-1 rounded transition-colors ${
              layoutMode === 'columns'
                ? 'bg-white text-indigo-700 shadow-sm font-medium'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="切换为分栏看板视图"
          >
            <Columns3 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">分栏</span>
          </button>
          <button
            type="button"
            onClick={() => onToggleLayoutMode?.('free')}
            className={`flex items-center gap-1 text-xs px-2 py-1 rounded transition-colors ${
              layoutMode !== 'columns'
                ? 'bg-white text-indigo-700 shadow-sm font-medium'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="切换为自由画布网格视图"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">画布</span>
          </button>
        </div>

        {onToggleImmersive && (
          <button
            type="button"
            onClick={onToggleImmersive}
            className={`flex items-center gap-1 text-xs px-2 py-1.5 rounded border transition-colors cursor-pointer shadow-xs ${
              isImmersive
                ? 'bg-indigo-50 border-indigo-400 text-indigo-700 font-medium'
                : 'border-slate-300 text-slate-600 hover:bg-slate-50'
            }`}
            title={isImmersive ? '退出沉浸模式（展开顶部导航）' : '收起顶部导航，进入沉浸工作模式'}
          >
            {isImmersive ? <Minimize2 className="w-3.5 h-3.5 text-indigo-600" /> : <Maximize2 className="w-3.5 h-3.5 text-slate-500" />}
            <span className="hidden md:inline">{isImmersive ? '还原' : '沉浸'}</span>
          </button>
        )}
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
