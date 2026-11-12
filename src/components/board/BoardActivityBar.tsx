import React, { useState } from 'react';
import {
  Plus, Columns3, LayoutGrid, FolderGit, Terminal, Globe,
  Rocket, Link2, Layers, Clock, Maximize2, Minimize2, Brain,
  HelpCircle, ChevronLeft, ChevronRight, Flame, Cpu
} from 'lucide-react';
import type { Board } from '../../types';
import type { DevServerStatus } from './DevServerModal';

interface Props {
  board: Board;
  layoutMode: 'free' | 'columns';
  onToggleLayoutMode: (mode: 'free' | 'columns') => void;
  onNewCard: () => void;
  onOpenRepo: () => void;
  onOpenDevServer: () => void;
  devServerStatus?: DevServerStatus | null;
  onOpenWebview: () => void;
  onOpenReleaseApproval: () => void;
  onOpenSources: () => void;
  onOpenTrending: () => void;
  onOpenAgentFleet?: () => void;
  onKickoff?: () => void;
  kickoffRunning?: boolean;
  onOpenMemory?: () => void;
  showSidebar: boolean;
  onToggleSidebar: () => void;
  showTimeline: boolean;
  onToggleTimeline: () => void;
  isImmersive?: boolean;
  onToggleImmersive?: () => void;
  onOpenHelp: () => void;
}

export default function BoardActivityBar({
  board,
  layoutMode,
  onToggleLayoutMode,
  onNewCard,
  onOpenRepo,
  onOpenDevServer,
  devServerStatus,
  onOpenWebview,
  onOpenReleaseApproval,
  onOpenSources,
  onOpenTrending,
  onOpenAgentFleet,
  onKickoff,
  kickoffRunning,
  onOpenMemory,
  showSidebar,
  onToggleSidebar,
  showTimeline,
  onToggleTimeline,
  isImmersive,
  onToggleImmersive,
  onOpenHelp,
}: Props) {
  const [isExpanded, setIsExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('board_activity_bar_expanded') === 'true';
    } catch {
      return false;
    }
  });

  const toggleExpand = () => {
    setIsExpanded(prev => {
      const next = !prev;
      try {
        localStorage.setItem('board_activity_bar_expanded', String(next));
      } catch {}
      return next;
    });
  };

  const isDevRunning = devServerStatus?.status === 'running';
  const isDevStarting = devServerStatus?.status === 'starting';

  return (
    <aside
      className={`bg-white border-r border-slate-200 flex flex-col justify-between py-2 transition-all duration-200 z-20 select-none flex-shrink-0 ${
        isExpanded ? 'w-36' : 'w-12'
      }`}
    >
      {/* ── Top Group: Main Navigation & Dev Tools ─────────────────── */}
      <div className="flex flex-col items-center gap-1 px-1.5 w-full">
        {/* New Card */}
        <button
          type="button"
          onClick={onNewCard}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 bg-indigo-600 text-white hover:bg-indigo-700' : 'justify-center text-indigo-600 hover:bg-indigo-50'
          }`}
          title="新建卡片 (快捷键 N)"
        >
          <div className="relative flex items-center justify-center">
            <Plus className="w-4 h-4" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">新建卡片</span>
              <kbd className="text-[10px] bg-indigo-500/50 text-white px-1.5 py-0.2 rounded font-mono">N</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>新建卡片</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">N</kbd>
            </span>
          )}
        </button>

        {/* View Switcher: Free vs Columns */}
        <button
          type="button"
          onClick={() => onToggleLayoutMode(layoutMode === 'columns' ? 'free' : 'columns')}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title={`当前：${layoutMode === 'columns' ? '分栏看板' : '自由画布'} (快捷键 V 切换)`}
        >
          <div className="relative flex items-center justify-center">
            {layoutMode === 'columns' ? (
              <Columns3 className="w-4 h-4 text-indigo-600" />
            ) : (
              <LayoutGrid className="w-4 h-4 text-indigo-600" />
            )}
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">
                {layoutMode === 'columns' ? '分栏视图' : '画布视图'}
              </span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">V</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>视图: {layoutMode === 'columns' ? '分栏' : '画布'}</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">V</kbd>
            </span>
          )}
        </button>

        <div className="w-full my-1 border-b border-slate-200" />

        {/* Git Repo & Diff */}
        <button
          type="button"
          onClick={onOpenRepo}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title={`代码仓与变动 (快捷键 G)${board.working_dir ? `：${board.working_dir}` : ''}`}
        >
          <div className="relative flex items-center justify-center">
            <FolderGit className="w-4 h-4 text-indigo-600" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">代码仓库</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">G</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>代码仓 (Git)</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">G</kbd>
            </span>
          )}
        </button>

        {/* K0 Project Kickoff Pipeline */}
        {onKickoff && (
          <button
            type="button"
            onClick={onKickoff}
            disabled={kickoffRunning}
            className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative disabled:opacity-60 ${
              kickoffRunning
                ? isExpanded ? 'px-2.5 bg-amber-50 text-amber-800' : 'justify-center bg-amber-50 text-amber-600'
                : isExpanded ? 'px-2.5 text-emerald-700 hover:bg-emerald-50' : 'justify-center text-emerald-600 hover:bg-emerald-50'
            }`}
            title="项目启动流水：拉取飞书待办 → 开发助手拆分（含 Sprint 归置）→ 派发项目 Worker → 自动监督结算 → 更新 Sprints → 回写飞书"
          >
            <div className="relative flex items-center justify-center">
              <Rocket className={`w-4 h-4 ${kickoffRunning ? 'animate-pulse' : ''}`} />
            </div>
            {isExpanded && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="text-xs font-medium truncate">{kickoffRunning ? '流水执行中…' : '项目启动流水'}</span>
              </div>
            )}
            {!isExpanded && (
              <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
                <span>项目启动流水（拉待办→拆分→派发→回写）</span>
              </span>
            )}
          </button>
        )}

        {/* Project Memory (三层记忆查看与治理) */}
        {onOpenMemory && (
          <button
            type="button"
            onClick={onOpenMemory}
            className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
              isExpanded ? 'px-2.5 text-emerald-700 hover:bg-emerald-50' : 'justify-center text-emerald-600 hover:bg-emerald-50'
            }`}
            title="项目记忆：决策/踩坑账本、SOP、全局记忆——查看、编辑与整理"
          >
            <div className="relative flex items-center justify-center">
              <Brain className="w-4 h-4" />
            </div>
            {isExpanded && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="text-xs font-medium truncate">项目记忆</span>
              </div>
            )}
            {!isExpanded && (
              <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
                <span>项目记忆（账本/SOP/全局记忆）</span>
              </span>
            )}
          </button>
        )}

        {/* Agent Fleet & Quota Hub */}
        {onOpenAgentFleet && (
          <button
            type="button"
            onClick={onOpenAgentFleet}
            className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
              isExpanded ? 'px-2.5 text-indigo-700 hover:bg-indigo-50' : 'justify-center text-indigo-600 hover:bg-indigo-50'
            }`}
            title="分布式 Agent 算力集群与额度管理 (快捷键 A)"
          >
            <div className="relative flex items-center justify-center">
              <Cpu className="w-4 h-4 text-indigo-600" />
            </div>
            {isExpanded && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="text-xs font-medium truncate">Agent 集群</span>
                <kbd className="text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.2 rounded font-mono">A</kbd>
              </div>
            )}
            {!isExpanded && (
              <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
                <span>Agent 集群与额度</span>
                <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">A</kbd>
              </span>
            )}
          </button>
        )}

        {/* Dev Server Console */}
        <button
          type="button"
          onClick={onOpenDevServer}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isDevRunning
              ? isExpanded ? 'px-2.5 bg-emerald-50 text-emerald-800' : 'justify-center bg-emerald-50 text-emerald-600'
              : isDevStarting
              ? isExpanded ? 'px-2.5 bg-amber-50 text-amber-800' : 'justify-center bg-amber-50 text-amber-600'
              : isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title="本地服务控制台 (快捷键 D)"
        >
          <div className="relative flex items-center justify-center">
            <Terminal className={`w-4 h-4 ${isDevRunning ? 'text-emerald-600' : 'text-slate-600'}`} />
            {isDevRunning && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 animate-pulse ring-2 ring-white" />
            )}
            {isDevStarting && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 animate-pulse ring-2 ring-white" />
            )}
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">本地服务</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">D</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>本地服务 {isDevRunning ? '(运行中)' : ''}</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">D</kbd>
            </span>
          )}
        </button>

        {/* Webview Live Preview */}
        <button
          type="button"
          onClick={onOpenWebview}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title="网页实时预览 (快捷键 P)"
        >
          <div className="relative flex items-center justify-center">
            <Globe className="w-4 h-4 text-indigo-600" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">网页预览</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">P</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>网页预览 (Webview)</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">P</kbd>
            </span>
          )}
        </button>

        {/* Release Approval */}
        <button
          type="button"
          onClick={onOpenReleaseApproval}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-purple-700 hover:bg-purple-50' : 'justify-center text-purple-600 hover:bg-purple-50'
          }`}
          title="发版与审批流 (快捷键 R)"
        >
          <div className="relative flex items-center justify-center">
            <Rocket className="w-4 h-4 text-purple-600" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">发版审批</span>
              <kbd className="text-[10px] bg-purple-100 text-purple-700 px-1.5 py-0.2 rounded font-mono">R</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>发版审批</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">R</kbd>
            </span>
          )}
        </button>

        {/* External Sources & Lark */}
        <button
          type="button"
          onClick={onOpenSources}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title="数据源与飞书同步 (快捷键 E)"
        >
          <div className="relative flex items-center justify-center">
            <Link2 className="w-4 h-4 text-slate-600" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">数据源</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">E</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>数据源 / 飞书</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">E</kbd>
            </span>
          )}
        </button>

        {/* Trending TOP Hub */}
        <button
          type="button"
          onClick={onOpenTrending}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-amber-800 hover:bg-amber-50' : 'justify-center text-amber-600 hover:bg-amber-50'
          }`}
          title="全网 TOP 热点与灵感发现 (快捷键 H)"
        >
          <div className="relative flex items-center justify-center">
            <Flame className="w-4 h-4 text-amber-500" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">全网热点</span>
              <kbd className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded font-mono border border-amber-200">H</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>全网热点 (TOP)</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">H</kbd>
            </span>
          )}
        </button>

        <div className="w-full my-1 border-b border-slate-200" />

        {/* Sprint Sidebar Toggle */}
        <button
          type="button"
          onClick={onToggleSidebar}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            showSidebar
              ? isExpanded ? 'px-2.5 bg-indigo-50 text-indigo-700 font-semibold' : 'justify-center bg-indigo-50 text-indigo-600'
              : isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title="迭代 Sprint 侧栏 (快捷键 S)"
        >
          <div className="relative flex items-center justify-center">
            <Layers className="w-4 h-4" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">Sprint 迭代</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">S</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>迭代侧栏</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">S</kbd>
            </span>
          )}
        </button>

        {/* Timeline Toggle */}
        <button
          type="button"
          onClick={onToggleTimeline}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            showTimeline
              ? isExpanded ? 'px-2.5 bg-indigo-50 text-indigo-700 font-semibold' : 'justify-center bg-indigo-50 text-indigo-600'
              : isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title="时间线视图 (快捷键 T)"
        >
          <div className="relative flex items-center justify-center">
            <Clock className="w-4 h-4" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">时间线</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">T</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>时间线</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">T</kbd>
            </span>
          )}
        </button>
      </div>

      {/* ── Bottom Group: Zen Mode, Shortcuts Help & Expand Toggle ─── */}
      <div className="flex flex-col items-center gap-1 px-1.5 w-full">
        {/* Immersive / Zen Mode */}
        {onToggleImmersive && (
          <button
            type="button"
            onClick={onToggleImmersive}
            className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
              isImmersive
                ? isExpanded ? 'px-2.5 bg-indigo-50 text-indigo-700 font-semibold' : 'justify-center bg-indigo-50 text-indigo-600'
                : isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-800'
            }`}
            title="沉浸模式 (快捷键 Z)"
          >
            <div className="relative flex items-center justify-center">
              {isImmersive ? <Minimize2 className="w-4 h-4 text-indigo-600" /> : <Maximize2 className="w-4 h-4" />}
            </div>
            {isExpanded && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="text-xs font-medium truncate">{isImmersive ? '退出沉浸' : '沉浸模式'}</span>
                <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">Z</kbd>
              </div>
            )}
            {!isExpanded && (
              <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
                <span>{isImmersive ? '退出沉浸模式' : '进入沉浸模式'}</span>
                <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">Z</kbd>
              </span>
            )}
          </button>
        )}

        {/* Shortcuts Help */}
        <button
          type="button"
          onClick={onOpenHelp}
          className={`w-full flex items-center gap-2 rounded-lg py-2 transition-colors cursor-pointer group relative ${
            isExpanded ? 'px-2.5 text-slate-700 hover:bg-slate-100' : 'justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-800'
          }`}
          title="快捷键速查 (快捷键 ?)"
        >
          <div className="relative flex items-center justify-center">
            <HelpCircle className="w-4 h-4" />
          </div>
          {isExpanded && (
            <div className="flex items-center justify-between flex-1 min-w-0">
              <span className="text-xs font-medium truncate">快捷键</span>
              <kbd className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.2 rounded font-mono border border-slate-200">?</kbd>
            </div>
          )}
          {!isExpanded && (
            <span className="absolute left-14 hidden group-hover:flex items-center gap-1.5 bg-slate-900 text-white text-xs px-2 py-1 rounded shadow-lg whitespace-nowrap z-50 pointer-events-none">
              <span>快捷键速查</span>
              <kbd className="text-[10px] bg-slate-800 text-slate-300 px-1 py-0.2 rounded font-mono">?</kbd>
            </span>
          )}
        </button>

        <div className="w-full my-1 border-b border-slate-200" />

        {/* Collapse / Expand Toggle Button */}
        <button
          type="button"
          onClick={toggleExpand}
          className="w-full h-8 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          title={isExpanded ? '收起左侧栏' : '展开左侧栏文字'}
        >
          {isExpanded ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
      </div>
    </aside>
  );
}
