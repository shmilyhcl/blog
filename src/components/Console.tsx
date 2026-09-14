import React, { useState, useEffect } from 'react';
import { Database, Calendar, Server, Globe, RefreshCw, Layers, Cpu, Shield, BarChart3 } from 'lucide-react';
import { McpTool, CronSchedule, CollectedItem } from '../types';
import { confirmDialog, showToast } from './feedback';
import TopologyTab from './console/TopologyTab';
import CronTab from './console/CronTab';
import McpTab from './console/McpTab';
import DatabaseTab from './console/DatabaseTab';
import ProviderTab from './console/ProviderTab';
import ProgressTab from './console/ProgressTab';
import MetricsTab from './console/MetricsTab';

type ConsoleTab = 'mcp' | 'cron' | 'database' | 'provider' | 'topology' | 'progress' | 'metrics';

interface ConsoleProps {
  status: {
    dbConnected: boolean;
    activeRuns: number;
    totalHistoryCount: number;
    activeSchedulesCount: number;
    totalCollectedArticles: number;
  };
  onRefreshStatus: () => void;
}

export default function Console({ status, onRefreshStatus }: ConsoleProps) {
  const [activeTab, setActiveTab] = useState<ConsoleTab>('topology');
  const [isLoading, setIsLoading] = useState(false);

  // Shared data rendered by the header stat cards and passed to tabs
  const [tools, setTools] = useState<McpTool[]>([]);
  const [schedules, setSchedules] = useState<CronSchedule[]>([]);
  const [collected, setCollected] = useState<CollectedItem[]>([]);

  // Badge data reported up by Progress/Metrics tabs
  const [progressBadge, setProgressBadge] = useState<{ total: number; completed: number }>({ total: 0, completed: 0 });
  const [metricsBadge, setMetricsBadge] = useState<{ totalCostUsd?: number } | null>(null);

  const fetchConsoleData = async () => {
    setIsLoading(true);
    try {
      const [toolsRes, cronRes, collRes] = await Promise.all([
        fetch('/api/mcp/tools'),
        fetch('/api/cron/schedules'),
        fetch('/api/collected')
      ]);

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

      const toolsData = await safeJson(toolsRes);
      const cronData = await safeJson(cronRes);
      const collData = await safeJson(collRes);

      setTools(toolsData?.tools || []);
      setSchedules(cronData?.schedules || []);
      setCollected(collData?.items || []);
    } catch (e) {
      console.error('Failed fetching console values', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchConsoleData();
  }, []);

  const handleClearDatabase = async () => {
    if (!(await confirmDialog({ title: '清空采集数据？', message: '所有已采集的 SQLite 数据条目将被删除，此操作不可恢复。', confirmText: '清空', danger: true }))) return;
    try {
      const res = await fetch('/api/collected/clear', { method: 'POST' });
      if (res.ok) {
        showToast('已清空采集数据', 'success');
        fetchConsoleData();
        onRefreshStatus();
      } else {
        showToast(`清空失败（HTTP ${res.status}）`, 'error');
      }
    } catch (e: any) {
      showToast(`清空失败：${e?.message || e}`, 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Metrics Row */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">SQLite 引擎关系客体</span>
            <Database className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 border border-slate-900 animate-pulse"></span>
            <span className="text-lg font-mono font-black text-slate-900">active.db</span>
          </div>
          <p className="text-xs text-slate-500 pt-1 leading-relaxed">常驻宿主物理表架构：runs, logs, schedules, items</p>
        </div>

        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">MCP 服务器工具层</span>
            <Server className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-lg font-mono font-black text-slate-900">{tools.length} 个已注册工具</span>
          </div>
          <p className="text-xs text-slate-500 pt-1 font-mono leading-relaxed">开放虚拟协议网关：/api/mcp</p>
        </div>

        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">周期策略探针调度挂载</span>
            <Calendar className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-lg font-mono font-black text-slate-900">
              {status.activeSchedulesCount} 条监测周期环
            </span>
          </div>
          <p className="text-xs text-slate-500 pt-1 leading-relaxed">系统状态：正常监听挂载的并发后台线程</p>
        </div>

        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">已落库并爬得的条目</span>
            <Globe className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-lg font-mono font-black text-slate-900">
              {status.totalCollectedArticles} 篇持久化文献
            </span>
            {status.totalCollectedArticles > 0 && (
              <button
                onClick={handleClearDatabase}
                className="text-xs text-rose-600 hover:text-rose-800 font-mono font-bold px-2 py-0.5 border-2 border-slate-900 bg-white hover:bg-slate-50 cursor-pointer shadow-[1px_1px_0px_0px_rgba(15,23,42,1)]"
              >
                清空数据关系
              </button>
            )}
          </div>
          <p className="text-xs text-slate-500 pt-1 leading-relaxed">持久归档于 SQLite items 微结构内</p>
        </div>
      </div>

      {/* Main Switch Panel */}
      <div className="bg-white border-2 border-slate-900 rounded-none overflow-hidden shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-b-2 border-slate-900 px-6 py-4 bg-slate-50 gap-4">
          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <button
              onClick={() => setActiveTab('topology')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'topology'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600 animate-pulse" />
                <span>智能体协同与数据流拓扑 (Visualizer)</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('cron')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'cron'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4" />
                <span>后台定时 Cron 数据调度</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('mcp')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'mcp'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4" />
                <span>MCP 网络虚拟服务器注册端</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('database')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'database'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4" />
                <span>SQLite 关系数据库阅览柜</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('provider')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'provider'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4" />
                <span>大模型厂商与引擎配置</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('progress')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'progress'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4" />
                <span>大型项目进度追踪</span>
                {progressBadge.total > 0 && (
                  <span className="ml-1 px-1.5 py-0.5 text-[9px] bg-indigo-100 text-indigo-700 rounded-none font-bold">
                    {progressBadge.completed}/{progressBadge.total}
                  </span>
                )}
              </div>
            </button>

            <button
              onClick={() => setActiveTab('metrics')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'metrics'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-amber-600" />
                <span>系统指标与连接池状态</span>
                {metricsBadge && (
                  <span className="ml-1 px-1.5 py-0.5 text-[9px] bg-amber-100 text-amber-700 rounded-none font-bold">
                    ${metricsBadge.totalCostUsd?.toFixed(2)}
                  </span>
                )}
              </div>
            </button>
          </div>

          <button
            onClick={() => {
              fetchConsoleData();
              onRefreshStatus();
            }}
            disabled={isLoading}
            className="self-start sm:self-center flex items-center gap-2 px-3 py-1.5 text-xs text-slate-800 bg-white border-2 border-slate-900 font-bold hover:bg-slate-50 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-indigo-600' : ''}`} />
            <span>刷新最新统计状况</span>
          </button>
        </div>

        <div className="p-6">
          {/* DATA FLOW & AGENT TOPOLOGY VISUALIZER */}
          {activeTab === 'topology' && (
            <TopologyTab
              schedules={schedules}
              tools={tools}
              collected={collected}
              status={status}
              onDataChanged={fetchConsoleData}
              onRefreshStatus={onRefreshStatus}
            />
          )}

          {/* CRON Tab */}
          {activeTab === 'cron' && (
            <CronTab schedules={schedules} onDataChanged={fetchConsoleData} onRefreshStatus={onRefreshStatus} />
          )}

          {/* MCP Tab */}
          {activeTab === 'mcp' && (
            <McpTab tools={tools} onDataChanged={fetchConsoleData} onRefreshStatus={onRefreshStatus} />
          )}

          {/* DATABASE Tab */}
          {activeTab === 'database' && (
            <DatabaseTab collected={collected} onClearCollected={handleClearDatabase} />
          )}

          {/* PROVIDER Tab */}
          {activeTab === 'provider' && (
            <ProviderTab onRefreshStatus={onRefreshStatus} />
          )}

          {/* PROGRESS Tab */}
          {activeTab === 'progress' && (
            <ProgressTab onProgress={setProgressBadge} />
          )}

          {/* METRICS Tab */}
          {activeTab === 'metrics' && (
            <MetricsTab onMetrics={setMetricsBadge} />
          )}
        </div>
      </div>
    </div>
  );
}
