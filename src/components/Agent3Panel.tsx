import React, { useState, useEffect } from 'react';
import { BookOpen, RefreshCw, XCircle, Plus, Trash2 } from 'lucide-react';
import StoryWorkflow from './StoryWorkflow';
import { confirmDialog, showToast } from './feedback';

interface StoryRun {
  id: string;
  title: string;
  theme: string;
  status: 'draft' | 'running' | 'completed' | 'failed';
  createdAt: string;
}

export default function Agent3Panel() {
  const [runs, setRuns] = useState<StoryRun[]>([]);
  const [activeRun, setActiveRun] = useState<StoryRun | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newTheme, setNewTheme] = useState('');

  const safeJson = async (res: Response) => {
    if (!res.ok) return null;
    try { return await res.json(); } catch { return null; }
  };

  const fetchRuns = async () => {
    const res = await fetch('/api/story/runs');
    const data = await safeJson(res);
    if (data) setRuns(data.runs || []);
  };

  useEffect(() => { fetchRuns(); }, []);

  const handleCreateRun = async () => {
    if (!newTitle || !newTheme) return;
    const res = await fetch('/api/story/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: newTitle, theme: newTheme })
    });
    const data = await safeJson(res);
    if (data) {
      setActiveRun(data);
      fetchRuns();
    }
  };

  const handleDeleteRun = async (id: string) => {
    if (!(await confirmDialog({ title: '删除这个创作任务？', message: '任务及其节点将从历史中移除，此操作不可恢复。', confirmText: '删除', danger: true }))) return;
    const res = await fetch(`/api/story/runs/${id}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('已删除创作任务', 'success');
    } else {
      showToast(`删除失败（HTTP ${res.status}）`, 'error');
    }
    if (activeRun?.id === id) { setActiveRun(null); }
    fetchRuns();
  };

  if (activeRun) {
    return (
      <div className="flex flex-col h-[calc(100vh-120px)]">
        {/* Header */}
        <div className="bg-white rounded-xl border border-slate-200 p-3 mb-3 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setActiveRun(null)}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer rounded hover:bg-slate-100"
              >
                ← 返回列表
              </button>
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  📖 {activeRun.title}
                </h2>
                <p className="text-xs text-slate-500">{activeRun.theme}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Workflow Canvas */}
        <StoryWorkflow runId={activeRun.id} runTitle={activeRun.title} />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left Column */}
      <div className="lg:col-span-4 space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center gap-2 text-slate-700 pb-2 border-b border-slate-100">
            <BookOpen className="w-4 h-4 text-rose-500" />
            <h3 className="text-xs font-semibold uppercase tracking-wide">创作任务</h3>
          </div>

          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="小说标题..."
            className="w-full bg-slate-50 border border-slate-200 text-sm text-slate-700 p-2 rounded-lg focus:outline-none focus:border-rose-400"
          />
          <textarea
            value={newTheme}
            onChange={(e) => setNewTheme(e.target.value)}
            placeholder="故事主题/简介..."
            rows={3}
            className="w-full bg-slate-50 border border-slate-200 text-sm text-slate-700 p-2 rounded-lg focus:outline-none focus:border-rose-400 resize-none"
          />
          <button
            onClick={handleCreateRun}
            disabled={!newTitle || !newTheme}
            className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium px-4 py-2 rounded-lg transition-all cursor-pointer disabled:opacity-40"
          >
            <Plus className="w-4 h-4" />
            创建创作任务
          </button>
        </div>

        {/* History */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between text-slate-700 pb-2 border-b border-slate-100">
            <span className="text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5">
              📚 历史记录
            </span>
            <button onClick={fetchRuns} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-2 max-h-[400px] overflow-y-auto custom-scrollbar">
            {runs.length === 0 ? (
              <div className="text-center py-6 text-xs text-slate-400 font-mono">暂无创作任务。</div>
            ) : (
              runs.map(r => (
                <div
                  key={r.id}
                  onClick={() => setActiveRun(r)}
                  className={`w-full text-left p-3 rounded-none border-2 text-xs flex justify-between items-center cursor-pointer transition-all ${
                    activeRun?.id === r.id
                      ? 'bg-rose-50 text-rose-900 border-rose-200'
                      : 'bg-slate-50/50 text-slate-700 border-slate-100 hover:bg-slate-50'
                  }`}
                >
                  <div className="space-y-1 overflow-hidden pr-2">
                    <div className={`font-bold ${activeRun?.id === r.id ? 'text-rose-600' : 'text-slate-800'}`}>{r.title}</div>
                    <p className="truncate text-slate-500 text-[10px]">{r.theme.slice(0, 50)}...</p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className={`px-1.5 py-0.5 rounded text-[8px] font-bold ${
                      r.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                      r.status === 'failed' ? 'bg-rose-100 text-rose-700' :
                      r.status === 'running' ? 'bg-blue-100 text-blue-700' :
                      'bg-slate-100 text-slate-600'
                    }`}>{r.status}</span>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDeleteRun(r.id); }}
                      className="text-slate-400 hover:text-rose-500 p-0.5 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Right: Placeholder */}
      <div className="lg:col-span-8 flex items-center justify-center">
        <div className="text-center space-y-4 p-12">
          <BookOpen className="w-16 h-16 text-rose-200 mx-auto" />
          <div>
            <p className="text-base font-bold text-slate-600">选择一个创作任务开始写小说</p>
            <p className="text-xs text-slate-400 font-mono mt-1">或在左侧创建新的创作任务</p>
          </div>
        </div>
      </div>
    </div>
  );
}
