import React, { lazy, Suspense, useState, useEffect } from 'react';
import { Terminal, Shield, FileCode, Cpu, Settings, Database, Activity, RefreshCw, Layers, Server, FolderOpen, BookOpen, Code2, Library, LayoutGrid, ChevronDown, ChevronUp, LogOut } from 'lucide-react';
import { ToastHost, ConfirmHost } from './components/feedback';
import ErrorBoundary from './components/ErrorBoundary';

// Code splitting: each panel loads on first visit, then stays mounted
// (hidden) to preserve its state across tab switches.
const Console = lazy(() => import('./components/Console'));
const Agent1Panel = lazy(() => import('./components/Agent1Panel'));
const Agent2Panel = lazy(() => import('./components/Agent2Panel'));
const Agent3Panel = lazy(() => import('./components/Agent3Panel'));
const ProjectsPanel = lazy(() => import('./components/ProjectsPanel'));
const TechTemplatesPanel = lazy(() => import('./components/TechTemplatesPanel'));
const KnowledgePanel = lazy(() => import('./components/KnowledgePanel'));
const BoardWorkspace = lazy(() => import('./components/board/BoardWorkspace'));
const AgentFleetPanel = lazy(() => import('./components/AgentFleetPanel'));

type TabKey = 'board' | 'projects' | 'developer' | 'fleet' | 'knowledge' | 'templates' | 'console' | 'tasker' | 'story';

const TAB_KEYS: TabKey[] = ['board', 'projects', 'developer', 'fleet', 'knowledge', 'templates', 'console', 'tasker', 'story'];

function tabFromHash(): TabKey | null {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash.startsWith('board-') || hash === 'board') {
    return 'board';
  }
  return TAB_KEYS.includes(hash as TabKey) ? (hash as TabKey) : null;
}

function PanelFallback() {
  return (
    <div className="h-64 flex items-center justify-center text-slate-400 text-xs font-mono animate-soft-pulse">
      加载中…
    </div>
  );
}

function HeaderClock() {
  const [time, setTime] = useState(() => new Date());
  useEffect(() => {
    const clockInterval = setInterval(() => {
      if (!document.hidden) setTime(new Date());
    }, 1000);
    return () => clearInterval(clockInterval);
  }, []);
  return <span className="text-slate-500">{time.toLocaleTimeString('zh-CN')}</span>;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>(() => tabFromHash() ?? 'board');
  const [visitedTabs, setVisitedTabs] = useState<Set<TabKey>>(() => new Set([tabFromHash() ?? 'board']));

  const [isImmersive, setIsImmersive] = useState<boolean>(() => {
    try {
      return localStorage.getItem('app_immersive_mode') === 'true';
    } catch {
      return false;
    }
  });

  const toggleImmersive = () => {
    setIsImmersive(prev => {
      const next = !prev;
      try {
        localStorage.setItem('app_immersive_mode', String(next));
      } catch {}
      return next;
    });
  };

  // Mount a panel's chunk on first visit; keep it mounted afterwards.
  // The active tab is mirrored to location.hash so refresh restores it.
  const openTab = (tab: TabKey) => {
    setActiveTab(tab);
    setVisitedTabs(prev => (prev.has(tab) ? prev : new Set(prev).add(tab)));
    if (tabFromHash() !== tab) {
      window.history.replaceState(null, '', `#${tab}`);
    }
  };

  // Sync active tab when browser back/forward or hash changes
  useEffect(() => {
    const onHashChange = () => {
      const nextTab = tabFromHash();
      if (nextTab) {
        setActiveTab(nextTab);
        setVisitedTabs(prev => (prev.has(nextTab) ? prev : new Set(prev).add(nextTab)));
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Server health state
  const [status, setStatus] = useState({
    dbConnected: true,
    activeRuns: 0,
    awaitingClaudeDev: 0,
    awaitingTasker: 0,
    totalHistoryCount: 0,
    activeSchedulesCount: 0,
    totalCollectedArticles: 0
  });

  const fetchStatus = async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        const contentType = res.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
          const data = await res.json();
          setStatus(data);
        }
      }
    } catch (e) {
      console.error('Failed fetching server health status', e);
    }
  };

  useEffect(() => {
    fetchStatus();
    // Refresh status periodically
    const statusInterval = setInterval(fetchStatus, 5000);

    return () => {
      clearInterval(statusInterval);
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100 text-slate-900 font-sans antialiased selection:bg-indigo-200/60 flex flex-col">
      {/* Upper Navigation Header */}
      <header className={`border-b border-slate-200 bg-white/80 backdrop-blur-lg sticky top-0 z-40 shadow-sm transition-all duration-200 ${isImmersive ? 'hidden' : ''}`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-4">

          {/* Left: Title */}
          <div className="flex items-center gap-3">
            <div className="w-3.5 h-3.5 bg-emerald-500 rounded-full flex-shrink-0 animate-soft-pulse shadow-lg shadow-emerald-500/30"></div>
            <div>
              <h1 className="text-base font-display font-bold tracking-tight text-slate-900 flex items-center gap-2">
                <span>多智能体双重编排系统</span>
                <span className="text-[9px] bg-indigo-100 text-indigo-700 font-mono font-bold px-1.5 py-0.5 rounded-full leading-none border border-indigo-200">
                  BETA V1.5
                </span>
              </h1>
              <p className="text-[11px] text-slate-400 font-mono tracking-tight">
                SQLITE 持久化 &bull; 虚拟 MCP &bull; 多模型支持
              </p>
            </div>
          </div>

          {/* Tab Navigation */}
          <div className="flex items-center gap-1 p-1 bg-slate-100/60 rounded-xl overflow-x-auto max-w-full">
            <button
              onClick={() => openTab('board')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'board'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>工作看板</span>
              </div>
            </button>

            <button
              onClick={() => openTab('projects')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'projects'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <FolderOpen className="w-3.5 h-3.5" />
                <span>项目检视</span>
              </div>
            </button>

            <button
              onClick={() => openTab('developer')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'developer'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5" />
                <span>开发者助手</span>
                {status.awaitingClaudeDev > 0 && (
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse ml-0.5" title={`${status.awaitingClaudeDev} 个运行等待审批`} />
                )}
              </div>
            </button>

            <button
              onClick={() => openTab('fleet')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'fleet'
                  ? 'text-white bg-indigo-600 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
              title="全局统一注册、发行多机/多实例 Agent 与每日额度治理"
            >
              <div className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" />
                <span>Agent 发行中心</span>
              </div>
            </button>

            <button
              onClick={() => openTab('knowledge')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'knowledge'
                  ? 'text-white bg-teal-600 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Library className="w-3.5 h-3.5" />
                <span>知识库</span>
              </div>
            </button>

            <button
              onClick={() => openTab('templates')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'templates'
                  ? 'text-white bg-purple-600 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Code2 className="w-3.5 h-3.5" />
                <span>提示词管理</span>
              </div>
            </button>

            <button
              onClick={() => openTab('console')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'console'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5" />
                <span>控制台</span>
              </div>
            </button>

            <button
              onClick={() => openTab('tasker')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'tasker'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" />
                <span>数据抓取</span>
                {status.awaitingTasker > 0 && (
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse ml-0.5" title={`${status.awaitingTasker} 个运行等待审批`} />
                )}
              </div>
            </button>

            <button
              onClick={() => openTab('story')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer flex-shrink-0 whitespace-nowrap ${
                activeTab === 'story'
                  ? 'text-white bg-rose-600 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5" />
                <span>小说创作</span>
              </div>
            </button>
          </div>

          {/* Core System Status */}
          <div className="flex items-center gap-2 text-xs font-mono">
            <div className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-soft-pulse"></span>
              <span className="text-slate-700 font-semibold">{window.location.port || '80'}</span>
            </div>

            <div className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
              <Database className="w-3 h-3 text-indigo-500" />
              <span className="text-indigo-600 font-semibold">active.db</span>
            </div>

            <div className="hidden xl:flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
              <HeaderClock />
            </div>

            <button
              onClick={fetchStatus}
              title="刷新状态"
              className="p-1.5 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-700 rounded-lg border border-slate-200 transition-all cursor-pointer hover:shadow-sm"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={toggleImmersive}
              title="收起顶部导航 (沉浸工作模式)"
              className="flex items-center gap-1 px-2 py-1 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200 transition-all cursor-pointer text-xs hover:shadow-sm"
            >
              <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline text-[11px] font-medium">收起菜单</span>
            </button>

            {status?.authRequired && (
              <button
                onClick={async () => {
                  try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
                  window.dispatchEvent(new Event('dao:logout'));
                }}
                title="退出登录并锁定控制台"
                className="flex items-center gap-1 px-2 py-1 bg-white hover:bg-rose-50 text-slate-600 hover:text-rose-700 rounded-lg border border-slate-200 hover:border-rose-200 transition-all cursor-pointer text-xs hover:shadow-sm"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline text-[11px] font-medium">退出</span>
              </button>
            )}
          </div>

        </div>
      </header>

      {/* Floating Header Restore Button when Immersive (not shown in board to prevent overlap with board toolbar) */}
      {isImmersive && activeTab !== 'board' && (
        <div className="fixed top-2.5 right-4 z-50 flex items-center gap-2">
          <button
            onClick={toggleImmersive}
            title="展开顶部导航 (退出沉浸模式)"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white/95 hover:bg-white text-slate-700 hover:text-slate-900 text-xs font-medium rounded-full shadow-md border border-slate-200/90 backdrop-blur transition-all hover:scale-105 cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5 text-indigo-600" />
            <span>展开菜单</span>
          </button>
        </div>
      )}

      {/* Primary Dashboard workspace container */}
      <main className={
        isImmersive && activeTab === 'board'
          ? 'w-full px-2 py-1.5 flex-1 flex flex-col min-h-screen'
          : 'max-w-7xl mx-auto w-full px-4 sm:px-6 py-4 space-y-4 flex-1'
      }>
        {/* All panels stay mounted (hidden via CSS) so switching tabs
            preserves each panel's local state — active run, form inputs,
            selected docs, canvas edits. Lazy chunks load on first visit. */}
        <div>
          {visitedTabs.has('board') && (
            <div className={activeTab === 'board' ? (isImmersive ? 'flex-1 flex flex-col min-h-screen' : '') : 'hidden'}>
              <ErrorBoundary fallbackTitle="工作看板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <div className={isImmersive ? 'flex-1 flex flex-col min-h-[calc(100vh-20px)]' : 'flex-1 flex flex-col min-h-[calc(100vh-120px)]'}>
                    <BoardWorkspace isImmersive={isImmersive} onToggleImmersive={toggleImmersive} />
                  </div>
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('projects') && (
            <div className={activeTab === 'projects' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="项目管理面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <ProjectsPanel onRefreshStatus={fetchStatus} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('developer') && (
            <div className={activeTab === 'developer' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="Agent 开发面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <Agent1Panel onRefreshStatus={fetchStatus} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('fleet') && (
            <div className={activeTab === 'fleet' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="全局 Agent 发行中心面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <AgentFleetPanel />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('knowledge') && (
            <div className={activeTab === 'knowledge' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="知识库面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <KnowledgePanel />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('templates') && (
            <div className={activeTab === 'templates' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="技术模板面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <TechTemplatesPanel />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('console') && (
            <div className={activeTab === 'console' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="系统控制台遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <Console status={status} onRefreshStatus={fetchStatus} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('tasker') && (
            <div className={activeTab === 'tasker' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="任务编排面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <Agent2Panel onRefreshStatus={fetchStatus} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
          {visitedTabs.has('story') && (
            <div className={activeTab === 'story' ? '' : 'hidden'}>
              <ErrorBoundary fallbackTitle="故事流面板遇到渲染错误">
                <Suspense fallback={<PanelFallback />}>
                  <Agent3Panel />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
        </div>

      </main>

      {/* Global feedback layer */}
      <ToastHost />
      <ConfirmHost />

      {/* Subtle bottom footer */}
      {!isImmersive && (
        <footer className="bg-white/60 backdrop-blur border-t border-slate-200 py-2 text-[10px] text-slate-400 font-mono">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 flex justify-between items-center">
            <span className="text-emerald-500 font-semibold">[就绪]</span>
            <span>MCP 服务端: {window.location.host}/api/mcp &bull; SQLITE 运行中</span>
          </div>
        </footer>
      )}
    </div>
  );
}
