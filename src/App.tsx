import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Terminal, Shield, FileCode, Cpu, Settings, Database, Activity, RefreshCw, Layers, Server, FolderOpen, BookOpen, Code2, Library } from 'lucide-react';
import Console from './components/Console';
import Agent1Panel from './components/Agent1Panel';
import Agent2Panel from './components/Agent2Panel';
import Agent3Panel from './components/Agent3Panel';
import ProjectsPanel from './components/ProjectsPanel';
import TechTemplatesPanel from './components/TechTemplatesPanel';
import KnowledgePanel from './components/KnowledgePanel';

export default function App() {
  const [activeTab, setActiveTab] = useState<'developer' | 'tasker' | 'story' | 'knowledge' | 'projects' | 'templates' | 'console'>('developer');
  const [time, setTime] = useState(new Date());

  // Server health state
  const [status, setStatus] = useState({
    dbConnected: true,
    activeRuns: 0,
    totalHistoryCount: 0,
    activeSchedulesCount: 0,
    totalCollectedArticles: 0
  });

  const fetchStatus = async () => {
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
    // Clock tick
    const clockInterval = setInterval(() => setTime(new Date()), 1000);

    return () => {
      clearInterval(statusInterval);
      clearInterval(clockInterval);
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100 text-slate-900 font-sans antialiased selection:bg-indigo-200/60 flex flex-col">
      {/* Upper Navigation Header */}
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur-lg sticky top-0 z-40 shadow-sm">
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
          <div className="flex items-center gap-1 p-1 bg-slate-100/60 rounded-xl">
            <button
              onClick={() => setActiveTab('developer')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
                activeTab === 'developer'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5" />
                <span>开发者助手</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('tasker')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
                activeTab === 'tasker'
                  ? 'text-white bg-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" />
                <span>数据抓取</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('story')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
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

            <button
              onClick={() => setActiveTab('knowledge')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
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
              onClick={() => setActiveTab('projects')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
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
              onClick={() => setActiveTab('templates')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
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
              onClick={() => setActiveTab('console')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all cursor-pointer ${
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
          </div>

          {/* Core System Status */}
          <div className="flex items-center gap-2 text-xs font-mono">
            <div className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-soft-pulse"></span>
              <span className="text-slate-700 font-semibold">3000</span>
            </div>

            <div className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
              <Database className="w-3 h-3 text-indigo-500" />
              <span className="text-indigo-600 font-semibold">active.db</span>
            </div>

            <div className="hidden xl:flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg">
              <span className="text-slate-500">{time.toLocaleTimeString('zh-CN')}</span>
            </div>

            <button
              onClick={fetchStatus}
              className="p-1.5 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-700 rounded-lg border border-slate-200 transition-all cursor-pointer hover:shadow-sm"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

        </div>
      </header>

      {/* Primary Dashboard workspace container */}
      <main className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-4 space-y-4 flex-1">
        {/* Dynamic Route View Transitions */}
        <div>
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.15 }}
            >
              {activeTab === 'developer' && (
                <Agent1Panel onRefreshStatus={fetchStatus} />
              )}
              {activeTab === 'tasker' && (
                <Agent2Panel onRefreshStatus={fetchStatus} />
              )}
              {activeTab === 'story' && (
                <Agent3Panel />
              )}
              {activeTab === 'knowledge' && (
                <KnowledgePanel />
              )}
              {activeTab === 'projects' && (
                <ProjectsPanel onRefreshStatus={fetchStatus} />
              )}
              {activeTab === 'templates' && (
                <TechTemplatesPanel />
              )}
              {activeTab === 'console' && (
                <Console status={status} onRefreshStatus={fetchStatus} />
              )}
            </motion.div>
          </AnimatePresence>
        </div>

      </main>

      {/* Subtle bottom footer */}
      <footer className="bg-white/60 backdrop-blur border-t border-slate-200 py-2 text-[10px] text-slate-400 font-mono">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex justify-between items-center">
          <span className="text-emerald-500 font-semibold">[就绪]</span>
          <span>MCP 服务端: localhost:3000/api/mcp &bull; SQLITE 运行中</span>
        </div>
      </footer>
    </div>
  );
}
