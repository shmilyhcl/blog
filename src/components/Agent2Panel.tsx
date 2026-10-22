import React, { useState, useEffect, useRef } from 'react';
import { Play, FileText, CheckCircle, HelpCircle, Loader2, RefreshCw, XCircle, Terminal, Globe, Database, BookOpen, ChevronDown, Flame, X } from 'lucide-react';
import { AgentRun, AgentLog, CollectedItem } from '../types';
import WorkingDirInput from './WorkingDirInput';
import { confirmDialog, showToast } from './feedback';
import PushToBoardButton from './board/PushToBoardButton';

interface Agent2PanelProps {
  onRefreshStatus: () => void;
}

const TASK_TEMPLATES = [
  { label: '📰 Dev.to AI 热门', text: 'Extract 5 latest AI tool developments from Dev.to and write Markdown report' },
  { label: '🔥 HN 热门资讯', text: 'Fetch top 5 articles from Hacker News about technology trends and compile summary' },
  { label: '⭐ GitHub Trending', text: 'Scrape GitHub trending repositories for today and output analysis report' },
  { label: '📝 技术博客爬取', text: 'Fetch webpage content from given URLs, extract key points and write summary report' },
  { label: '🔍 竞品分析报告', text: 'Research and compare 3 competing products, output structured comparison table' },
  { label: '🔗 自定义 URL 列表', text: 'Fetch content from specific URLs and compile structured data report' }
];

export default function Agent2Panel({ onRefreshStatus }: Agent2PanelProps) {
  const [goal, setGoal] = useState(TASK_TEMPLATES[0].text);
  const [workingDir, setWorkingDir] = useState('assets');
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [logs, setLogs] = useState<AgentLog[]>([]);
  const [runsHistory, setRunsHistory] = useState<AgentRun[]>([]);
  const [collectedItems, setCollectedItems] = useState<CollectedItem[]>([]);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isPolling, setIsPolling] = useState(false);

  const consoleEndRef = useRef<HTMLDivElement>(null);
  const logContainerRef = useRef<HTMLDivElement>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [logFilter, setLogFilter] = useState<string>('');
  const [logSearch, setLogSearch] = useState<string>('');
  const [designPreview, setDesignPreview] = useState<string | null>(null);
  const [showTrendingPicker, setShowTrendingPicker] = useState(false);
  const [quickTrendingItems, setQuickTrendingItems] = useState<any[]>([]);
  const [quickTrendingLoading, setQuickTrendingLoading] = useState(false);

  const openTrendingPicker = async () => {
    setShowTrendingPicker(true);
    if (quickTrendingItems.length === 0) {
      setQuickTrendingLoading(true);
      try {
        const res = await fetch('/api/trending/items?category=tech');
        const data = await res.json();
        if (data.ok && Array.isArray(data.items)) {
          setQuickTrendingItems(data.items);
        }
      } catch (e) {
        console.error(e);
      } finally {
        setQuickTrendingLoading(false);
      }
    }
  };

  const safeJson = async (res: Response) => {
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) return null;
    try {
      return await res.json();
    } catch (_) {
      return null;
    }
  };

  const fetchCollected = async () => {
    try {
      const res = await fetch('/api/collected');
      const data = await safeJson(res);
      if (data && data.items) {
        setCollectedItems(data.items);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchHistoryAndActive = async () => {
    try {
      fetchCollected();
      const res = await fetch('/api/agent/runs');
      const data = await safeJson(res);
      const taskRuns = ((data && data.runs) || []).filter((r: AgentRun) => r.agentType === 'task-automation');
      setRunsHistory(taskRuns);

      // Only let manually-launched runs (id not prefixed with "cron-") lock the input.
      // Cron-triggered runs must not block the user from typing a new target.
      const running = taskRuns.find((r: AgentRun) => r.status === 'running' && !r.id.startsWith('cron-'));
      if (running) {
        setActiveRun(running);
        fetchLogs(running.id);
      } else if (activeRun) {
        // If stopped, pull final trace
        const finalRes = await fetch(`/api/agent/runs/${activeRun.id}`);
        const finalData = await safeJson(finalRes);
        if (finalData) {
          setActiveRun(finalData.run || null);
          setLogs(finalData.logs || []);
        }
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchLogs = async (runId: string) => {
    try {
      fetchCollected();
      const res = await fetch(`/api/agent/runs/${runId}`);
      const data = await safeJson(res);
      if (data) {
        setActiveRun(data.run || null);
        setLogs(data.logs || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    fetchHistoryAndActive();
  }, []);

  useEffect(() => {
    let eventSource: EventSource | null = null;

    if (activeRun && (activeRun.status === 'running' || activeRun.status === 'awaiting_design_review')) {
      setIsPolling(true);

      // Fetch design doc when awaiting review
      if (activeRun.status === 'awaiting_design_review' && !designPreview) {
        fetch(`/api/runs/${activeRun.id}/design`)
          .then(r => r.json())
          .then(data => { if (data.design) setDesignPreview(data.design); })
          .catch(() => {});
      }

      // Use SSE for real-time updates
      eventSource = new EventSource(`/api/agent/runs/${activeRun.id}/stream`);

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'logs' && data.logs) {
            setLogs(prev => {
              const existingIds = new Set(prev.map(l => l.id));
              const newLogs = data.logs.filter((l: any) => !existingIds.has(l.id));
              const next = [...prev, ...newLogs];
              return next.length > 500 ? next.slice(-500) : next;
            });
          }
          if (data.type === 'status' && data.run) {
            setActiveRun(prev => prev ? { ...prev, ...data.run } : null);
          }
          if (data.type === 'done') {
            eventSource?.close();
            setIsPolling(false);
            fetchHistoryAndActive();
          }
        } catch {
          // Ignore parse errors
        }
      };

      eventSource.onerror = () => {
        // Fallback to polling if SSE fails
        eventSource?.close();
        const interval = setInterval(() => {
          if (activeRun) fetchLogs(activeRun.id);
        }, 2000);
        setTimeout(() => clearInterval(interval), 30000); // stop fallback after 30s
      };
    } else {
      setIsPolling(false);
    }

    return () => {
      eventSource?.close();
    };
  }, [activeRun?.id, activeRun?.status]);

  // Smart scroll: only auto-scroll if user is near bottom; otherwise show "scroll to bottom" button
  useEffect(() => {
    const container = logContainerRef.current;
    if (!container) return;
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
    if (isNearBottom) {
      consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      setShowScrollBottom(false);
    } else {
      setShowScrollBottom(true);
    }
  }, [logs]);

  const handleLogScroll = () => {
    const container = logContainerRef.current;
    if (!container) return;
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 30;
    if (isNearBottom) {
      setShowScrollBottom(false);
    }
  };

  const scrollToBottomFn = () => {
    consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setShowScrollBottom(false);
  };

  const handleStartAgent = async () => {
    if (!goal) return;
    setIsLaunching(true);
    setLogs([]);
    try {
      const res = await fetch('/api/agent/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentType: 'task-automation',
          targetGoal: goal,
          maxTime: 120,
          maxTokens: 20000,
          maxChats: 6,
          workingDir
        })
      });

      const data = await safeJson(res);
      if (data) {
        setActiveRun(data);
        fetchLogs(data.id);
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsLaunching(false);
    }
  };

  const selectRunFromHistory = async (runId: string) => {
    try {
      const res = await fetch(`/api/agent/runs/${runId}`);
      const data = await safeJson(res);
      if (data) {
        setActiveRun(data.run || null);
        setLogs(data.logs || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteRun = async (runId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!(await confirmDialog({ title: '删除这条执行记录？', message: '该运行将从历史中移除，此操作不可恢复。', confirmText: '删除', danger: true }))) return;
    try {
      const res = await fetch(`/api/agent/runs/${runId}`, { method: 'DELETE' });
      if (res.ok) {
        if (activeRun?.id === runId) {
          setActiveRun(null);
          setLogs([]);
        }
        showToast('已删除执行记录', 'success');
        fetchHistoryAndActive();
        onRefreshStatus();
      } else {
        showToast(`删除失败（HTTP ${res.status}）`, 'error');
      }
    } catch (e: any) {
      showToast(`删除失败：${e?.message || e}`, 'error');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Target Column */}
      <div className="lg:col-span-3 space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm hover-lift">
          <div className="flex items-center gap-2 text-slate-700 pb-2 border-b border-slate-100">
            <FileText className="w-4 h-4 text-amber-500" />
            <h3 className="text-xs font-semibold uppercase tracking-wide">任务说明</h3>
          </div>

          <p className="text-[11px] text-slate-500 font-sans leading-relaxed">
            自动将目标拆解为独立控制循环，爬取网页并持久化到 SQLite，最终输出 Markdown 报告。
          </p>

          <div className="border-t border-slate-100 pt-2 text-[10px] text-slate-400 font-mono space-y-1.5">
            <div className="flex items-center gap-1.5"><span className="text-amber-500 font-bold">01</span> 目标拆解设计</div>
            <div className="flex items-center gap-1.5"><span className="text-amber-500 font-bold">02</span> MCP 工具链抓取</div>
            <div className="flex items-center gap-1.5"><span className="text-amber-500 font-bold">03</span> 数据清洗入库</div>
            <div className="flex items-center gap-1.5"><span className="text-amber-500 font-bold">04</span> 汇编报告输出</div>
          </div>
        </div>

        {/* History Panel */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between text-slate-700 pb-2 border-b border-slate-100">
            <span className="text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-amber-500" />
              <span>运行记录</span>
            </span>
            <button
              onClick={fetchHistoryAndActive}
              className="p-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-all cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-2 max-h-[220px] overflow-y-auto custom-scrollbar pt-1 pr-1">
            {runsHistory.length === 0 ? (
              <div className="text-center py-6 text-xs text-slate-400 font-mono">暂无任务运行记录。</div>
            ) : (
              runsHistory.map(r => (
                <div
                  key={r.id}
                  onClick={() => selectRunFromHistory(r.id)}
                  className={`w-full text-left p-3 rounded-none border-2 text-xs flex justify-between items-center cursor-pointer transition-all ${
                    activeRun?.id === r.id
                      ? 'bg-amber-50 text-amber-900 border-amber-200'
                      : 'bg-slate-50/50 text-slate-700 border-slate-100 hover:bg-slate-50 hover:border-slate-200'
                  }`}
                >
                  <div className="space-y-1 overflow-hidden pr-2">
                    <div className={`font-mono truncate font-semibold ${activeRun?.id === r.id ? 'text-amber-400' : 'text-amber-600'}`}>ID: {r.id}</div>
                    <p className={`truncate font-sans ${activeRun?.id === r.id ? 'text-slate-300' : 'text-slate-600'}`}>{r.targetGoal}</p>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className={`px-1.5 py-0.5 rounded-none text-[10px] font-mono leading-none ${
                      r.status === 'completed'
                        ? 'bg-emerald-100 text-emerald-800 font-bold border border-emerald-400'
                        : r.status === 'failed'
                        ? 'bg-rose-100 text-rose-800 font-bold border border-rose-400'
                        : r.status === 'interrupted'
                        ? 'bg-amber-100 text-amber-800 font-bold border border-amber-400'
                        : 'bg-blue-100 text-blue-900 font-bold border border-blue-400 animate-pulse'
                    }`}>
                      {r.status === 'completed' ? '已完成' : r.status === 'failed' ? '已失败' : r.status === 'interrupted' ? '已中断' : '运行中'}
                    </span>

                    {r.status === 'interrupted' && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          fetch(`/api/agent/runs/${r.id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
                            .then(res => res.json())
                            .then(data => {
                              if (data.success) fetchHistoryAndActive();
                            });
                        }}
                        className="px-2 py-0.5 text-[10px] font-bold bg-amber-500 hover:bg-amber-600 text-white rounded-none border border-amber-600 cursor-pointer transition-all"
                      >
                        ▶ 继续
                      </button>
                    )}

                    {(r.status === 'completed' || r.status === 'failed') && (
                      <div onClick={(e) => e.stopPropagation()}>
                        <PushToBoardButton runId={r.id} title={r.targetGoal} />
                      </div>
                    )}

                    <button
                      onClick={(e) => handleDeleteRun(r.id, e)}
                      className="text-slate-400 hover:text-rose-500 p-0.5 transition-colors"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Live Scrape Results Panel */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between text-slate-700 pb-2 border-b border-slate-100">
            <span className="text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-indigo-500" />
              <span>采集成果</span>
            </span>
            <span className="text-[9px] bg-indigo-50 text-indigo-600 px-2 py-0.5 rounded-full font-mono font-medium border border-indigo-100">
              共 {collectedItems.length} 篇
            </span>
          </div>

          {/* Source Statistics */}
          {collectedItems.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {Object.entries(
                collectedItems.reduce((acc, item) => {
                  const src = item.source || '其他';
                  acc[src] = (acc[src] || 0) + 1;
                  return acc;
                }, {} as Record<string, number>)
              ).slice(0, 6).map(([src, count]) => (
                <div key={src} className="bg-slate-50 border border-slate-100 p-1.5 rounded text-center">
                  <div className="text-[9px] text-slate-500 font-mono truncate">{src}</div>
                  <div className="text-sm font-bold text-indigo-600">{count}</div>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2 max-h-[300px] overflow-y-auto custom-scrollbar pt-1">
            {collectedItems.length === 0 ? (
              <div className="text-center py-6 text-[11px] text-slate-400 font-mono">
                暂无采集成果，启动任务后将实时落库
              </div>
            ) : (
              collectedItems.slice(0, 10).map(item => {
                const isExpanded = expandedItemId === item.id;
                return (
                  <div
                    key={item.id}
                    onClick={() => setExpandedItemId(isExpanded ? null : item.id)}
                    className="bg-slate-50 border border-slate-100 p-2.5 rounded-lg text-xs space-y-1.5 cursor-pointer hover:bg-slate-50 hover:border-slate-200 transition-all hover-lift"
                  >
                    <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                      <span className="text-indigo-600 font-bold uppercase">{item.source || 'Scraped'}</span>
                      <span>{new Date(item.timestamp).toLocaleTimeString()}</span>
                    </div>
                    <h4 className="font-bold text-slate-900 leading-snug line-clamp-2">
                      {item.title}
                    </h4>
                    {isExpanded ? (
                      <p className="text-[11px] text-slate-700 font-sans leading-relaxed pt-1.5 border-t border-slate-200 whitespace-pre-wrap">
                        {item.content}
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-500 font-sans leading-normal line-clamp-2">
                        {item.content}
                      </p>
                    )}
                    <div className="flex justify-end pt-0.5">
                      <span className="text-[9px] text-slate-400 font-mono">
                        {isExpanded ? '点击折叠 ▴' : '点击展开 ▾'}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {collectedItems.length > 10 && (
            <div className="text-center text-[10px] text-slate-400 font-mono pt-1">
              仅显示前 10 条，共 {collectedItems.length} 条
            </div>
          )}
        </div>
      </div>

      {/* Launcher & Screen */}
      <div className="lg:col-span-9 flex flex-col space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center gap-2 text-slate-700">
            <FileText className="w-4 h-4 text-amber-500" />
            <h3 className="text-xs font-semibold uppercase tracking-wide">抓取目标</h3>
          </div>

          <div className="space-y-3">
            <textarea
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="输入数据抓取目标..."
              rows={3}
              className="w-full bg-slate-50 border border-slate-200 text-sm text-slate-700 p-3 rounded-lg focus:ring-2 focus:ring-amber-500/20 focus:border-amber-400 focus:outline-none font-sans leading-relaxed transition-all disabled:opacity-50"
              disabled={activeRun?.status === 'running'}
            />

            <WorkingDirInput value={workingDir} onChange={setWorkingDir} accent="amber" />

            {(!activeRun || activeRun.status !== 'running') && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={openTrendingPicker}
                  className="text-[11px] font-semibold px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 flex items-center gap-1 transition-all cursor-pointer shadow-xs hover-lift"
                  title="从全网 TOP 热榜中直接挑选调研主题"
                >
                  <Flame className="w-3.5 h-3.5 text-amber-600 animate-pulse" />
                  🔥 从全网热点挑选
                </button>
                {TASK_TEMPLATES.map((tmpl) => (
                  <button
                    key={tmpl.label}
                    onClick={() => setGoal(tmpl.text)}
                    className="text-[11px] font-medium px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-amber-600 hover:border-amber-200 hover:bg-amber-50/50 transition-all cursor-pointer hover-lift"
                  >
                    {tmpl.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                onClick={handleStartAgent}
                disabled={isLaunching || activeRun?.status === 'running'}
                className="flex items-center justify-center gap-2 bg-amber-600 hover:bg-amber-700 text-white font-medium text-sm px-5 py-2 rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isLaunching ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>启动中...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>启动抓取</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Console stream */}
        <div className="bg-slate-950 rounded-xl border border-slate-800 overflow-hidden shadow-lg flex flex-col h-[calc(100vh-320px)] min-h-[400px] terminal-glow">
          <div className="bg-slate-900/80 backdrop-blur border-b border-slate-800 px-4 py-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80"></span>
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500/80"></span>
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80"></span>
              </div>
              <span className="text-[11px] font-mono text-slate-400">运行日志</span>
            </div>

            {activeRun && (
              <div className="flex items-center gap-3 text-[10px] font-mono">
                <span className="text-amber-400/80">ID: {activeRun.id}</span>
                <span className="text-slate-600">·</span>
                <span className="text-indigo-400/80">Token: {activeRun.currentTokens.toLocaleString()}</span>
                <span className="text-slate-600">·</span>
                <span className="text-emerald-400/80">{activeRun.currentChats}/{activeRun.maxChats}</span>

                {/* Progress indicator for running tasks */}
                {activeRun.status === 'running' && collectedItems.length > 0 && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span className="text-indigo-400 font-bold">📊 已采集 {collectedItems.length} 条</span>
                  </>
                )}

                {/* Export button when task is completed */}
                {activeRun.status === 'completed' && collectedItems.length > 0 && (
                  <>
                    <span className="text-slate-600">·</span>
                    <a
                      href={`/api/collected/export?runId=${activeRun.id}`}
                      download
                      className="px-2 py-0.5 text-[9px] font-bold bg-emerald-500 hover:bg-emerald-600 text-white rounded border border-emerald-600 cursor-pointer transition-all no-underline"
                    >
                      📥 导出报告
                    </a>
                  </>
                )}

                {activeRun.status === 'awaiting_design_review' && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span className="text-amber-500 font-bold">⏸ 等待设计审核</span>
                    <button
                      onClick={() => {
                        fetch(`/api/agent/runs/${activeRun.id}/design-approve`, { method: 'POST' })
                          .then(res => res.json())
                          .then(() => fetchHistoryAndActive());
                      }}
                      className="px-2 py-0.5 text-[9px] font-bold bg-emerald-500 hover:bg-emerald-600 text-white rounded border border-emerald-600 cursor-pointer transition-all"
                    >
                      ✅ 审核通过，继续
                    </button>
                  </>
                )}

                {activeRun.status === 'awaiting_requirements_confirm' && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span className="text-purple-500 font-bold">⏸ 需求待确认</span>
                    <button
                      onClick={() => {
                        fetch(`/api/agent/runs/${activeRun.id}/requirements-confirm`, { method: 'POST' })
                          .then(res => res.json())
                          .then(() => fetchHistoryAndActive());
                      }}
                      className="px-2 py-0.5 text-[9px] font-bold bg-purple-500 hover:bg-purple-600 text-white rounded border border-purple-600 cursor-pointer transition-all"
                    >
                      ✅ 确认需求，继续
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div ref={logContainerRef} onScroll={handleLogScroll} className="p-4 flex-1 overflow-y-auto space-y-3 custom-scrollbar relative">
            {/* Log Filter Bar */}
            {logs.length > 0 && (
              <div className="flex gap-2 mb-3 sticky top-0 z-10 bg-slate-100/95 backdrop-blur p-2 rounded-lg border border-slate-200">
                <select
                  value={logFilter}
                  onChange={(e) => setLogFilter(e.target.value)}
                  className="text-xs bg-white border border-slate-200 rounded px-2 py-1 focus:outline-none focus:border-amber-400"
                >
                  <option value="">全部类型</option>
                  <option value="agent_thought">🧠 Agent 思考</option>
                  <option value="result">📦 执行结果</option>
                  <option value="system">⚙️ 系统</option>
                  <option value="verification">🔬 验证</option>
                  <option value="claude">💬 Claude</option>
                </select>
                <input
                  type="text"
                  placeholder="🔍 搜索日志内容..."
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  className="flex-1 text-xs bg-white border border-slate-200 rounded px-2 py-1 focus:outline-none focus:border-amber-400"
                />
              </div>
            )}

            {logs.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center space-y-4 p-6">
                <Terminal className="w-10 h-10 text-slate-800 animate-pulse" />
                <div>
                  <p className="text-sm font-bold text-slate-500">控制台处于静息空闲态。</p>
                  <p className="text-xs text-gray-600 font-mono">配置好上方的抓取目标并启动，这里将实时流式渲染爬虫逻辑链的输出报文...</p>
                </div>
              </div>
            ) : (
              (() => {
                const filtered = logs.filter(log => {
                  if (logFilter && log.sender !== logFilter) return false;
                  if (logSearch && !log.message.toLowerCase().includes(logSearch.toLowerCase())) return false;
                  return true;
                });
                return filtered.length === 0
                  ? <div className="text-center text-xs text-slate-400 py-8">无匹配的日志</div>
                  : filtered.map((log) => {
                const isThought = log.sender === 'agent_thought';
                const isClaude = log.sender === 'claude';
                const isResult = log.sender === 'result';
                const isSys = log.sender === 'system';

                let badgeColor = 'bg-slate-800/60 text-slate-500';
                let senderLabel = log.sender.toUpperCase();

                if (isThought) {
                  badgeColor = 'bg-purple-500/15 text-purple-400 border border-purple-500/20';
                  senderLabel = '💡 思考';
                } else if (isClaude) {
                  badgeColor = 'bg-amber-500/15 text-amber-400 border border-amber-500/20';
                  senderLabel = '📝 交付简报';
                } else if (isResult) {
                  badgeColor = 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/20';
                  senderLabel = '🌐 抓取结果';
                } else if (isSys) {
                  badgeColor = 'bg-slate-800 text-indigo-400 border border-indigo-500/20';
                  senderLabel = '⚙️ 系统';
                }

                return (
                  <div key={log.id} className="space-y-1 animate-fadeIn">
                    <div className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded-md ${badgeColor}`}>
                        {senderLabel}
                      </span>
                      <span className="text-[9px] text-slate-600 font-mono">
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </span>
                    </div>

                    <div className="pl-2 border-l-2 border-slate-800 text-[11px] font-mono text-slate-400 whitespace-pre-wrap ml-1 leading-relaxed">
                      {log.message}
                    </div>
                  </div>
                );
              })
              })()
            )}

            {/* Floating scroll-to-bottom button */}
            {showScrollBottom && (
              <button
                onClick={scrollToBottomFn}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-slate-800/90 backdrop-blur hover:bg-slate-700 text-slate-400 hover:text-slate-200 p-1.5 rounded-full shadow-lg border border-slate-700 transition-all cursor-pointer"
                title="滚动到底部"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            )}
          </div>

          {isPolling && (
            <div className="bg-slate-900/80 backdrop-blur border-t border-slate-800 px-4 py-2 flex items-center justify-between text-[10px] text-amber-500/80 font-mono">
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>智能体运行中...</span>
              </span>
              <span className="animate-soft-pulse">● SSE 推送中</span>
            </div>
          )}

          {/* Design Preview Modal */}
          {designPreview && (
            <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => setDesignPreview(null)}>
              <div className="bg-white rounded-xl border-2 border-slate-900 max-w-4xl w-full max-h-[80vh] flex flex-col shadow-[8px_8px_0px_0px_rgba(0,0,0,0.3)]" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between p-4 border-b border-slate-200">
                  <h3 className="text-sm font-display font-black uppercase text-slate-900 flex items-center gap-2">
                    📐 架构设计文档 <span className="text-[10px] text-slate-400 font-mono font-normal">预览</span>
                  </h3>
                  <button onClick={() => setDesignPreview(null)} className="p-1 hover:bg-slate-100 rounded cursor-pointer">
                    <XCircle className="w-5 h-5 text-slate-500" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-4 bg-slate-50">
                  <pre className="text-xs font-mono whitespace-pre-wrap leading-relaxed text-slate-700">{designPreview}</pre>
                </div>
              </div>
            </div>
          )}

          {/* Quick Trending Topics Picker Modal */}
          {showTrendingPicker && (
            <div
              className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
              onClick={() => setShowTrendingPicker(false)}
            >
              <div
                className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[80vh] flex flex-col border border-slate-200 overflow-hidden"
                onClick={e => e.stopPropagation()}
              >
                <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50/70">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-amber-500 text-white flex items-center justify-center shadow-xs">
                      <Flame className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">从全网 TOP 热点选取调研主题</h3>
                      <p className="text-[11px] text-slate-500">点击任意条目即可快速填入 Agent2 自动化调研 Prompt</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowTrendingPicker(false)}
                    className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 divide-y divide-slate-100">
                  {quickTrendingLoading ? (
                    <div className="py-12 flex flex-col items-center justify-center text-slate-400 gap-2">
                      <RefreshCw className="w-6 h-6 animate-spin text-amber-500" />
                      <span className="text-xs">加载全网热门趋势中…</span>
                    </div>
                  ) : quickTrendingItems.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-xs">
                      暂无热点数据，请稍后重试
                    </div>
                  ) : (
                    quickTrendingItems.slice(0, 30).map((item, idx) => (
                      <div
                        key={item.id || idx}
                        onClick={() => {
                          setGoal(
                            `针对全网热点【${item.title}】(${item.platformName}) 进行深度调研分析。\n目标链接：${item.url}\n要求：\n1. 抓取并解析文章/项目核心内容与背景；\n2. 提取核心观点、技术要点与市场影响；\n3. 输出结构化 Markdown 调研分析报告并保存至 ${workingDir || 'assets'} 目录。`
                          );
                          setShowTrendingPicker(false);
                          showToast('已填入热点调研目标', 'success');
                        }}
                        className="py-2.5 px-3 rounded-xl hover:bg-amber-50/60 cursor-pointer transition-colors group flex items-start gap-3"
                      >
                        <span className="w-5 h-5 rounded-md bg-slate-100 text-slate-600 font-semibold text-[11px] flex items-center justify-center flex-shrink-0 mt-0.5 group-hover:bg-amber-200 group-hover:text-amber-900 transition-colors">
                          {idx + 1}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-0.5">
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-700">
                              {item.platformName}
                            </span>
                            {item.hotScore && (
                              <span className="text-[10px] text-amber-700 font-medium">
                                {item.hotScore}
                              </span>
                            )}
                          </div>
                          <h4 className="text-xs font-bold text-slate-800 group-hover:text-amber-800 line-clamp-1">
                            {item.title}
                          </h4>
                          {item.desc && (
                            <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                              {item.desc}
                            </p>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
