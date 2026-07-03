import React, { useState, useEffect } from 'react';
import { Play, FileText, CheckCircle, Loader2, RefreshCw, XCircle, BookOpen, Trash2, Sparkles, ChevronDown } from 'lucide-react';
import { StoryNodeType } from '../types';

interface StoryRun {
  id: string;
  title: string;
  theme: string;
  status: 'draft' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
}

interface StoryNode {
  id: string;
  runId: string;
  nodeType: StoryNodeType;
  status: 'pending' | 'running' | 'completed' | 'failed';
  input: string;
  output: string;
  dependsOn?: string | null;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

const NODE_CONFIG: Record<StoryNodeType, { label: string; icon: string; color: string; desc: string }> = {
  character:        { label: '角色设定', icon: '👤', color: 'blue', desc: '创建人物档案' },
  background:       { label: '背景设定', icon: '🌍', color: 'green', desc: '构建世界观' },
  reference:        { label: '参考资料', icon: '📚', color: 'purple', desc: '整理参考素材' },
  story:            { label: '故事提取', icon: '📖', color: 'amber', desc: '提取故事梗概' },
  chapter_outline:  { label: '章节提取', icon: '📑', color: 'indigo', desc: '分解章节大纲' },
  character_event:  { label: '人物事件', icon: '🎭', color: 'rose', desc: '提取人物和事件' },
  chapter_generate: { label: '章节生成', icon: '✍️', color: 'emerald', desc: '生成章节正文' }
};

export default function Agent3Panel() {
  const [runs, setRuns] = useState<StoryRun[]>([]);
  const [activeRun, setActiveRun] = useState<StoryRun | null>(null);
  const [nodes, setNodes] = useState<StoryNode[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [newTheme, setNewTheme] = useState('');
  const [selectedNodes, setSelectedNodes] = useState<StoryNodeType[]>([]);
  const [executing, setExecuting] = useState(false);
  const [expandedNode, setExpandedNode] = useState<string | null>(null);
  const [nodeInputs, setNodeInputs] = useState<Record<string, string>>({});

  const safeJson = async (res: Response) => {
    if (!res.ok) return null;
    try { return await res.json(); } catch { return null; }
  };

  const fetchRuns = async () => {
    const res = await fetch('/api/story/runs');
    const data = await safeJson(res);
    if (data) setRuns(data.runs || []);
  };

  const fetchRun = async (id: string) => {
    const res = await fetch(`/api/story/runs/${id}`);
    const data = await safeJson(res);
    if (data) {
      setActiveRun(data.run);
      setNodes(data.nodes || []);
    }
  };

  useEffect(() => { fetchRuns(); }, []);

  const handleCreateRun = async () => {
    if (!newTitle || !newTheme) return;
    const res = await fetch('/api/story/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: newTitle,
        theme: newTheme,
        selectedNodes: selectedNodes.length > 0 ? selectedNodes : Object.keys(NODE_CONFIG)
      })
    });
    const data = await safeJson(res);
    if (data) {
      setActiveRun(data);
      setNodes(data.nodes || []);
      fetchRuns();
    }
  };

  const handleExecuteNode = async (nodeType: StoryNodeType) => {
    if (!activeRun) return;
    setExecuting(true);
    const input = nodeInputs[nodeType] || nodes.find(n => n.nodeType === nodeType)?.input || activeRun.theme;
    const res = await fetch(`/api/story/runs/${activeRun.id}/nodes/${nodeType}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input })
    });
    const data = await safeJson(res);
    if (data) {
      fetchRun(activeRun.id);
    }
    setExecuting(false);
  };

  const handleExecuteAll = async () => {
    if (!activeRun) return;
    setExecuting(true);
    const res = await fetch(`/api/story/runs/${activeRun.id}/execute-all`, { method: 'POST' });
    const data = await safeJson(res);
    if (data) {
      fetchRun(activeRun.id);
      fetchRuns();
    }
    setExecuting(false);
  };

  const handleDeleteRun = async (id: string) => {
    if (!window.confirm('删除这个创作任务？')) return;
    await fetch(`/api/story/runs/${id}`, { method: 'DELETE' });
    if (activeRun?.id === id) { setActiveRun(null); setNodes([]); }
    fetchRuns();
  };

  const allCompleted = nodes.length > 0 && nodes.every(n => n.status === 'completed');

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left Column: Task List + Create */}
      <div className="lg:col-span-3 space-y-4">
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

          {/* Node Selection */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-500 font-bold uppercase">选择节点（不选则全部）</label>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(NODE_CONFIG).map(([type, cfg]) => (
                <button
                  key={type}
                  onClick={() => {
                    const isSelected = selectedNodes.includes(type as StoryNodeType);
                    setSelectedNodes(isSelected
                      ? selectedNodes.filter(n => n !== type)
                      : [...selectedNodes, type as StoryNodeType]);
                  }}
                  className={`px-1.5 py-0.5 text-[9px] rounded border transition-all cursor-pointer ${
                    selectedNodes.length === 0 || selectedNodes.includes(type as StoryNodeType)
                      ? 'bg-rose-50 border-rose-200 text-rose-700'
                      : 'bg-slate-50 border-slate-200 text-slate-400'
                  }`}
                >
                  {cfg.icon} {cfg.label}
                </button>
              ))}
            </div>
          </div>

          <button
            onClick={handleCreateRun}
            disabled={!newTitle || !newTheme}
            className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium px-4 py-2 rounded-lg transition-all cursor-pointer disabled:opacity-40"
          >
            <Sparkles className="w-4 h-4" />
            创建创作任务
          </button>
        </div>

        {/* History */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between text-slate-700 pb-2 border-b border-slate-100">
            <span className="text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-rose-500" />
              历史记录
            </span>
            <button onClick={fetchRuns} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-2 max-h-[300px] overflow-y-auto custom-scrollbar">
            {runs.length === 0 ? (
              <div className="text-center py-6 text-xs text-slate-400 font-mono">暂无创作任务。</div>
            ) : (
              runs.map(r => (
                <div
                  key={r.id}
                  onClick={() => fetchRun(r.id)}
                  className={`w-full text-left p-3 rounded-none border-2 text-xs flex justify-between items-center cursor-pointer transition-all ${
                    activeRun?.id === r.id
                      ? 'bg-rose-50 text-rose-900 border-rose-200'
                      : 'bg-slate-50/50 text-slate-700 border-slate-100 hover:bg-slate-50'
                  }`}
                >
                  <div className="space-y-1 overflow-hidden pr-2">
                    <div className={`font-mono truncate font-semibold ${activeRun?.id === r.id ? 'text-rose-500' : 'text-rose-600'}`}>
                      {r.title}
                    </div>
                    <p className="truncate text-slate-500 text-[10px]">{r.theme.slice(0, 40)}...</p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold ${
                      r.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                      r.status === 'failed' ? 'bg-rose-100 text-rose-700' :
                      r.status === 'running' ? 'bg-blue-100 text-blue-700 animate-pulse' :
                      'bg-slate-100 text-slate-600'
                    }`}>
                      {r.status === 'completed' ? '✅' : r.status === 'failed' ? '❌' : r.status === 'running' ? '⏳' : '📝'} {r.status}
                    </span>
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

      {/* Right Column: Node Grid */}
      <div className="lg:col-span-9 flex flex-col space-y-4">
        {activeRun ? (
          <>
            {/* Header */}
            <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    📖 {activeRun.title}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">{activeRun.theme}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className={`px-2 py-0.5 text-[10px] font-bold rounded ${
                    allCompleted ? 'bg-emerald-100 text-emerald-700' :
                    activeRun.status === 'running' ? 'bg-blue-100 text-blue-700 animate-pulse' :
                    'bg-slate-100 text-slate-600'
                  }`}>
                    {nodes.filter(n => n.status === 'completed').length}/{nodes.length} 完成
                  </span>
                  <button
                    onClick={handleExecuteAll}
                    disabled={executing || allCompleted}
                    className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-all cursor-pointer disabled:opacity-40"
                  >
                    {executing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                    一键执行
                  </button>
                </div>
              </div>
            </div>

            {/* Node Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {nodes.map(node => {
                const cfg = NODE_CONFIG[node.nodeType];
                const isExpanded = expandedNode === node.id;

                return (
                  <div
                    key={node.id}
                    className={`bg-white rounded-xl border-2 p-4 space-y-3 shadow-sm transition-all ${
                      node.status === 'completed' ? 'border-emerald-200 bg-emerald-50/30' :
                      node.status === 'running' ? 'border-blue-300 bg-blue-50/30 animate-pulse' :
                      node.status === 'failed' ? 'border-rose-200 bg-rose-50/30' :
                      'border-slate-200'
                    }`}
                  >
                    {/* Node Header */}
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-lg">{cfg.icon}</span>
                        <div>
                          <div className="text-sm font-bold text-slate-900">{cfg.label}</div>
                          <div className="text-[9px] text-slate-500">{cfg.desc}</div>
                        </div>
                      </div>
                      <span className={`px-1.5 py-0.5 text-[8px] font-bold rounded ${
                        node.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                        node.status === 'running' ? 'bg-blue-100 text-blue-700' :
                        node.status === 'failed' ? 'bg-rose-100 text-rose-700' :
                        'bg-slate-100 text-slate-500'
                      }`}>
                        {node.status === 'completed' ? '✅' : node.status === 'running' ? '⏳' : node.status === 'failed' ? '❌' : '⏸️'} {node.status}
                      </span>
                    </div>

                    {/* Input */}
                    {!isExpanded && (
                      <button
                        onClick={() => setExpandedNode(isExpanded ? null : node.id)}
                        className="w-full text-left text-[10px] text-slate-400 bg-slate-50 p-1.5 rounded border border-slate-100 hover:bg-slate-100 cursor-pointer"
                      >
                        {node.output ? '点击展开结果 ▾' : '点击输入内容 ▾'}
                      </button>
                    )}

                    {/* Expanded: Input + Execute */}
                    {isExpanded && (
                      <div className="space-y-2 animate-fadeIn">
                        <textarea
                          value={nodeInputs[node.nodeType] || node.input || activeRun.theme}
                          onChange={(e) => setNodeInputs(prev => ({ ...prev, [node.nodeType]: e.target.value }))}
                          placeholder="输入或修改内容..."
                          rows={3}
                          className="w-full bg-slate-50 border border-slate-200 text-xs text-slate-700 p-2 rounded focus:outline-none focus:border-rose-400 resize-none"
                        />
                        <button
                          onClick={() => handleExecuteNode(node.nodeType)}
                          disabled={executing}
                          className="w-full flex items-center justify-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-all cursor-pointer disabled:opacity-40"
                        >
                          {executing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                          执行生成
                        </button>
                      </div>
                    )}

                    {/* Output */}
                    {node.output && (
                      <div className="bg-white border border-slate-200 p-2 rounded max-h-[200px] overflow-y-auto custom-scrollbar">
                        <pre className="text-[10px] text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
                          {node.output.slice(0, isExpanded ? undefined : 150)}
                          {!isExpanded && node.output.length > 150 ? '...' : ''}
                        </pre>
                      </div>
                    )}

                    {/* Error */}
                    {node.error && (
                      <div className="text-[10px] text-rose-600 bg-rose-50 p-2 rounded border border-rose-200">
                        ❌ {node.error}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center space-y-4 p-12">
              <BookOpen className="w-12 h-12 text-rose-300 mx-auto" />
              <div>
                <p className="text-sm font-bold text-slate-600">选择一个创作任务开始写小说</p>
                <p className="text-xs text-slate-400 font-mono mt-1">或在左侧创建新的创作任务</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
