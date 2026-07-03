import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Play, Plus, XCircle, Loader2, BookOpen, Sparkles, ChevronDown, Save, Trash2, Zap } from 'lucide-react';
import { StoryNodeType } from '../types';

// ─── Types ──────────────────────────────────────────────────────────────────

interface WorkflowNode {
  id: string;
  type: StoryNodeType;
  x: number;
  y: number;
  input: string;
  output: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string;
}

interface WorkflowEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromPort: string;  // output port type
  toPort: string;    // input port type
}

// ─── Node Config ────────────────────────────────────────────────────────────

const NODE_CONFIG: Record<StoryNodeType, {
  label: string; icon: string; color: string; desc: string;
  inputPorts: { id: string; label: string; type: string }[];
  outputPorts: { id: string; label: string; type: string }[];
  prompt: string;
}> = {
  character: {
    label: '角色设定', icon: '👤', color: 'blue', desc: '创建人物档案',
    inputPorts: [{ id: 'theme', label: '主题', type: 'theme' }],
    outputPorts: [{ id: 'characters', label: '角色档案', type: 'characters' }],
    prompt: '你是专业的小说创作助手。请根据用户提供的故事主题，创建详细的角色档案。\n每个角色应包括：姓名、年龄、外貌特征、性格特点、背景故事、与其他角色的关系。\n请用中文输出，格式清晰。'
  },
  background: {
    label: '背景设定', icon: '🌍', color: 'green', desc: '构建世界观',
    inputPorts: [{ id: 'theme', label: '主题', type: 'theme' }],
    outputPorts: [{ id: 'background', label: '背景描述', type: 'background' }],
    prompt: '你是专业的小说创作助手。请根据用户提供的故事主题，构建详细的世界观和背景设定。\n应包括：时代背景、地点设定、社会环境、特殊规则、氛围基调。\n请用中文输出，便于后续章节创作参考。'
  },
  reference: {
    label: '参考资料', icon: '📚', color: 'purple', desc: '整理参考素材',
    inputPorts: [{ id: 'text', label: '文本/URL', type: 'text' }],
    outputPorts: [{ id: 'summary', label: '参考摘要', type: 'summary' }],
    prompt: '你是专业的小说创作助手。请根据用户提供的参考资料，提取关键信息并生成结构化的参考摘要。\n应包括：核心事件/概念、关键人物/组织、重要时间线、相关背景知识。\n请用中文输出，条理清晰。'
  },
  story: {
    label: '故事提取', icon: '📖', color: 'amber', desc: '提取故事梗概',
    inputPorts: [{ id: 'reference', label: '参考摘要', type: 'summary' }, { id: 'theme', label: '主题', type: 'theme' }],
    outputPorts: [{ id: 'outline', label: '故事梗概', type: 'story_outline' }],
    prompt: '你是专业的小说创作助手。请根据以下参考资料和主题，提取并创作一个完整的故事梗概。\n故事梗概应包括：故事主线、起承转合（开端→发展→高潮→结局）、核心冲突、主题思想。\n请用中文输出，结构清晰，情节引人入胜。'
  },
  chapter_outline: {
    label: '章节提取', icon: '📑', color: 'indigo', desc: '分解章节大纲',
    inputPorts: [{ id: 'story', label: '故事梗概', type: 'story_outline' }],
    outputPorts: [{ id: 'chapters', label: '章节大纲', type: 'chapter_outline' }],
    prompt: '你是专业的小说创作助手。请将以下故事梗概分解为 3-8 个章节的大纲。\n每个章节应包括：章节标题、本章主要内容、本章涉及的角色、情节推进。\n请用中文输出，章节之间要有连贯性和递进感。'
  },
  character_event: {
    label: '人物事件', icon: '🎭', color: 'rose', desc: '提取人物和事件',
    inputPorts: [{ id: 'chapters', label: '章节大纲', type: 'chapter_outline' }],
    outputPorts: [{ id: 'events', label: '人物事件表', type: 'character_events' }],
    prompt: '你是专业的小说创作助手。请根据以下章节大纲，提取每个章节中的人物和事件。\n格式：第 X 章：[章节标题] - 出场人物、主要事件、情感变化、关键线索。\n请用中文输出，清晰明了。'
  },
  chapter_generate: {
    label: '章节生成', icon: '✍️', color: 'emerald', desc: '生成章节正文',
    inputPorts: [
      { id: 'outline', label: '章节大纲', type: 'chapter_outline' },
      { id: 'characters', label: '角色档案', type: 'characters' },
      { id: 'background', label: '背景描述', type: 'background' }
    ],
    outputPorts: [{ id: 'content', label: '章节正文', type: 'chapter_content' }],
    prompt: '你是专业的小说创作助手。请根据以下章节大纲、角色设定和背景设定，生成完整的章节正文。\n要求：字数 1000-3000 字，符合角色性格和世界观设定，有对话、有描写、有情节推进。\n语言流畅，有画面感，结尾留有悬念或情感共鸣。\n请用中文创作，直接输出章节正文，不要加额外说明。'
  }
};

// Port compatibility: what output types can connect to what input types
const PORT_COMPATIBILITY: Record<string, string[]> = {
  'characters': ['characters'],
  'background': ['background'],
  'summary': ['summary'],
  'story_outline': ['story_outline'],
  'chapter_outline': ['chapter_outline'],
  'character_events': ['character_events'],
  'chapter_content': ['chapter_content'],
  'theme': ['theme'],
  'text': ['text'],
};

// ─── Main Component ─────────────────────────────────────────────────────────

export default function StoryWorkflow({ runId, runTitle }: { runId: string; runTitle: string }) {
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [edges, setEdges] = useState<WorkflowEdge[]>([]);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{ nodeId: string; port: string } | null>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [editingNode, setEditingNode] = useState<WorkflowNode | null>(null);
  const [executing, setExecuting] = useState(false);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);

  // Load workflow
  useEffect(() => {
    fetch(`/api/story/runs/${runId}/workflow`)
      .then(r => r.json())
      .then(data => {
        if (data.nodes) setNodes(data.nodes);
        if (data.edges) setEdges(data.edges);
      })
      .catch(() => {});
  }, [runId]);

  // Save workflow
  const saveWorkflow = useCallback(async () => {
    setSaving(true);
    await fetch(`/api/story/runs/${runId}/workflow`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodes, edges })
    });
    setSaving(false);
  }, [runId, nodes, edges]);

  // Auto-save on changes
  useEffect(() => {
    const timer = setTimeout(() => {
      if (nodes.length > 0 || edges.length > 0) saveWorkflow();
    }, 1000);
    return () => clearTimeout(timer);
  }, [nodes, edges, saveWorkflow]);

  // Add node from palette
  const addNode = (type: StoryNodeType) => {
    const id = `node-${Date.now()}`;
    const config = NODE_CONFIG[type];
    setNodes(prev => [...prev, {
      id, type, x: 100 + Math.random() * 200, y: 100 + Math.random() * 200,
      input: '', output: '', status: 'pending'
    }]);
  };

  // Remove node
  const removeNode = (nodeId: string) => {
    setNodes(prev => prev.filter(n => n.id !== nodeId));
    setEdges(prev => prev.filter(e => e.fromNode !== nodeId && e.toNode !== nodeId));
    if (selectedNode === nodeId) setSelectedNode(null);
  };

  // Start connecting
  const startConnect = (nodeId: string, port: string) => {
    setConnectingFrom({ nodeId, port });
  };

  // Complete connection
  const completeConnect = (nodeId: string, port: string) => {
    if (!connectingFrom) return;
    if (connectingFrom.nodeId === nodeId) return; // Can't connect to self

    // Check port compatibility
    const fromNode = nodes.find(n => n.id === connectingFrom.nodeId);
    const toNode = nodes.find(n => n.id === nodeId);
    if (!fromNode || !toNode) return;

    const fromConfig = NODE_CONFIG[fromNode.type];
    const toConfig = NODE_CONFIG[toNode.type];
    const fromPortDef = fromConfig.outputPorts.find(p => p.id === connectingFrom.port);
    const toPortDef = toConfig.inputPorts.find(p => p.id === port);

    if (!fromPortDef || !toPortDef) return;
    if (fromPortDef.type !== toPortDef.type) return; // Incompatible

    // Check if edge already exists
    const exists = edges.some(e => e.fromNode === connectingFrom.nodeId && e.toNode === nodeId && e.fromPort === connectingFrom.port && e.toPort === port);
    if (exists) { setConnectingFrom(null); return; }

    setEdges(prev => [...prev, {
      id: `edge-${Date.now()}`,
      fromNode: connectingFrom.nodeId,
      toNode: nodeId,
      fromPort: connectingFrom.port,
      toPort: port
    }]);
    setConnectingFrom(null);
  };

  // Mouse handlers for dragging
  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.target === canvasRef.current || (e.target as HTMLElement).classList.contains('canvas-bg')) {
      setSelectedNode(null);
      setConnectingFrom(null);
    }
  };

  const handleNodeMouseDown = (nodeId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const node = nodes.find(n => n.id === nodeId);
    if (!node) return;
    setDragging(nodeId);
    setDragOffset({ x: e.clientX - node.x, y: e.clientY - node.y });
  };

  useEffect(() => {
    if (!dragging) return;
    const handleMouseMove = (e: MouseEvent) => {
      setNodes(prev => prev.map(n =>
        n.id === dragging ? { ...n, x: e.clientX - dragOffset.x, y: e.clientY - dragOffset.y } : n
      ));
    };
    const handleMouseUp = () => setDragging(null);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => { window.removeEventListener('mousemove', handleMouseMove); window.removeEventListener('mouseup', handleMouseUp); };
  }, [dragging, dragOffset]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        setMousePos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      }
    };
    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, []);

  // Execute workflow
  const executeWorkflow = async () => {
    setExecuting(true);
    try {
      const res = await fetch(`/api/story/runs/${runId}/execute-workflow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes, edges })
      });
      const data = await res.json();
      if (data.results) {
        setNodes(prev => prev.map(n => {
          const result = data.results[n.id];
          if (result) {
            return { ...n, status: result.status === 'completed' ? 'completed' : 'failed', output: result.output || '', error: result.error };
          }
          return n;
        }));
      }
    } catch (e: any) {
      console.error('Workflow execution failed:', e);
    }
    setExecuting(false);
  };

  // Update node input
  const updateNodeInput = (nodeId: string, input: string) => {
    setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, input } : n));
  };

  // Get edge path
  const getEdgePath = (fromNode: WorkflowNode, fromPort: string, toNode: WorkflowNode, toPort: string) => {
    const fromConfig = NODE_CONFIG[fromNode.type];
    const toConfig = NODE_CONFIG[toNode.type];
    const fromPortIdx = fromConfig.outputPorts.findIndex(p => p.id === fromPort);
    const toPortIdx = toConfig.inputPorts.findIndex(p => p.id === toPort);
    const fromX = fromNode.x + 192; // right side of node (w-48 = 192px)
    const fromY = fromNode.y + 40 + fromPortIdx * 20;
    const toX = toNode.x; // left side of node
    const toY = toNode.y + 40 + toPortIdx * 20;
    const cp = (fromX + toX) / 2;
    return `M ${fromX} ${fromY} C ${cp} ${fromY}, ${cp} ${toY}, ${toX} ${toY}`;
  };

  return (
    <div className="flex h-[calc(100vh-200px)]">
      {/* Left: Node Palette */}
      <div className="w-48 bg-white border-r border-slate-200 p-3 space-y-2 overflow-y-auto">
        <h3 className="text-xs font-bold text-slate-700 uppercase flex items-center gap-1.5">
          <Plus className="w-3.5 h-3.5" /> 添加节点
        </h3>
        {Object.entries(NODE_CONFIG).map(([type, cfg]) => (
          <button
            key={type}
            onClick={() => addNode(type as StoryNodeType)}
            className="w-full text-left p-2 rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 transition-all cursor-pointer group"
          >
            <div className="flex items-center gap-2">
              <span className="text-lg">{cfg.icon}</span>
              <div>
                <div className="text-xs font-bold text-slate-800">{cfg.label}</div>
                <div className="text-[9px] text-slate-500">{cfg.desc}</div>
              </div>
            </div>
          </button>
        ))}
      </div>

      {/* Center: Canvas */}
      <div ref={canvasRef} className="flex-1 relative overflow-hidden canvas-bg bg-slate-50" onMouseDown={handleCanvasMouseDown}>
        {/* Grid background */}
        <div className="absolute inset-0 opacity-10" style={{
          backgroundImage: 'radial-gradient(circle, #94a3b8 1px, transparent 1px)',
          backgroundSize: '20px 20px'
        }} />

        {/* SVG Edges */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none">
          {edges.map(edge => {
            const fromNode = nodes.find(n => n.id === edge.fromNode);
            const toNode = nodes.find(n => n.id === edge.toNode);
            if (!fromNode || !toNode) return null;
            return (
              <g key={edge.id}>
                <path
                  d={getEdgePath(fromNode, edge.fromPort, toNode, edge.toPort)}
                  fill="none"
                  stroke={fromNode.status === 'completed' && toNode.status === 'completed' ? '#10b981' : '#94a3b8'}
                  strokeWidth="2"
                  strokeDasharray={fromNode.status === 'running' ? '5,5' : undefined}
                />
              </g>
            );
          })}
          {/* Connecting line preview */}
          {connectingFrom && (
            <path
              d={`M ${nodes.find(n => n.id === connectingFrom.nodeId)?.x || 0 + 200} ${nodes.find(n => n.id === connectingFrom.nodeId)?.y || 0 + 60} C ${(nodes.find(n => n.id === connectingFrom.nodeId)?.x || 0 + 200) + (mousePos.x - (nodes.find(n => n.id === connectingFrom.nodeId)?.x || 0 + 200)) / 2} ${nodes.find(n => n.id === connectingFrom.nodeId)?.y || 0 + 60}, ${(nodes.find(n => n.id === connectingFrom.nodeId)?.x || 0 + 200) + (mousePos.x - (nodes.find(n => n.id === connectingFrom.nodeId)?.x || 0 + 200)) / 2} ${mousePos.y}, ${mousePos.x} ${mousePos.y}`}
              fill="none"
              stroke="#f43f5e"
              strokeWidth="2"
              strokeDasharray="4,4"
            />
          )}
        </svg>

        {/* Nodes */}
        {nodes.map(node => {
          const cfg = NODE_CONFIG[node.type];
          const isSelected = selectedNode === node.id;
          return (
            <div
              key={node.id}
              className={`absolute w-48 rounded-xl border-2 shadow-lg cursor-move select-none transition-shadow ${
                node.status === 'completed' ? 'border-emerald-300 bg-emerald-50/80' :
                node.status === 'running' ? 'border-blue-400 bg-blue-50/80 animate-pulse' :
                node.status === 'failed' ? 'border-rose-300 bg-rose-50/80' :
                isSelected ? 'border-slate-900 bg-white' : 'border-slate-200 bg-white'
              }`}
              style={{ left: node.x, top: node.y, zIndex: isSelected ? 10 : 1 }}
              onMouseDown={(e) => handleNodeMouseDown(node.id, e)}
              onClick={(e) => { e.stopPropagation(); setSelectedNode(node.id); }}
              onDoubleClick={() => setEditingNode(node)}
            >
              {/* Node Header */}
              <div className="px-3 py-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm">{cfg.icon}</span>
                  <span className="text-xs font-bold text-slate-800">{cfg.label}</span>
                </div>
                <button
                  onClick={(e) => { e.stopPropagation(); removeNode(node.id); }}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Input Ports */}
              <div className="px-3 pb-1 space-y-0.5">
                {cfg.inputPorts.map(port => (
                  <div key={port.id} className="flex items-center gap-1">
                    <button
                      className={`w-3 h-3 rounded-full border-2 transition-all cursor-crosshair ${
                        connectingFrom ? 'bg-rose-200 border-rose-400' : 'bg-slate-200 border-slate-400 hover:bg-emerald-300 hover:border-emerald-500'
                      }`}
                      onClick={(e) => { e.stopPropagation(); completeConnect(node.id, port.id); }}
                      title={port.label}
                    />
                    <span className="text-[9px] text-slate-500">{port.label}</span>
                  </div>
                ))}
              </div>

              {/* Output Ports */}
              <div className="px-3 pt-1 pb-2 space-y-0.5">
                {cfg.outputPorts.map(port => (
                  <div key={port.id} className="flex items-center justify-end gap-1">
                    <span className="text-[9px] text-slate-500">{port.label}</span>
                    <button
                      className={`w-3 h-3 rounded-full border-2 transition-all cursor-crosshair ${
                        connectingFrom ? 'bg-rose-200 border-rose-400' : 'bg-slate-200 border-slate-400 hover:bg-rose-300 hover:border-rose-500'
                      }`}
                      onClick={(e) => { e.stopPropagation(); startConnect(node.id, port.id); }}
                      title={`连接: ${port.label}`}
                    />
                  </div>
                ))}
              </div>

              {/* Status Badge */}
              {node.status !== 'pending' && (
                <div className={`px-2 py-0.5 text-[8px] font-bold text-center ${
                  node.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                  node.status === 'running' ? 'bg-blue-100 text-blue-700' :
                  'bg-rose-100 text-rose-700'
                }`}>
                  {node.status === 'completed' ? '✅ 完成' : node.status === 'running' ? '⏳ 执行中' : '❌ 失败'}
                </div>
              )}
            </div>
          );
        })}

        {/* Empty state */}
        {nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="text-center space-y-3">
              <BookOpen className="w-12 h-12 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-500">从左侧拖拽或点击添加节点</p>
              <p className="text-xs text-slate-400">连接节点的输出和输入端口来创建流程</p>
            </div>
          </div>
        )}
      </div>

      {/* Right: Node Editor Panel */}
      {editingNode && (
        <div className="w-80 bg-white border-l border-slate-200 p-4 space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              {NODE_CONFIG[editingNode.type].icon} {NODE_CONFIG[editingNode.type].label}
            </h3>
            <button onClick={() => setEditingNode(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
              <XCircle className="w-4 h-4" />
            </button>
          </div>

          <div>
            <label className="text-[10px] text-slate-500 font-bold uppercase">输入内容</label>
            <textarea
              value={editingNode.input || editingNode.input === '' ? editingNode.input : (nodes.find(n => n.id === editingNode.id)?.input || '')}
              onChange={(e) => {
                const val = e.target.value;
                setNodes(prev => prev.map(n => n.id === editingNode.id ? { ...n, input: val } : n));
                setEditingNode(prev => prev ? { ...prev, input: val } : null);
              }}
              placeholder="输入或修改内容..."
              rows={6}
              className="w-full bg-slate-50 border border-slate-200 text-xs text-slate-700 p-2 rounded-lg focus:outline-none focus:border-rose-400 resize-none mt-1"
            />
          </div>

          {editingNode.output && (
            <div>
              <label className="text-[10px] text-slate-500 font-bold uppercase">输出结果</label>
              <div className="bg-slate-50 border border-slate-200 p-2 rounded-lg mt-1 max-h-[300px] overflow-y-auto">
                <pre className="text-[10px] text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
                  {editingNode.output}
                </pre>
              </div>
            </div>
          )}

          {/* Execute single node */}
          <button
            onClick={async () => {
              setExecuting(true);
              const input = editingNode.input || runTitle;
              const res = await fetch(`/api/story/runs/${runId}/execute-node`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nodeId: editingNode.id, nodeType: editingNode.type, input, edges })
              });
              const data = await res.json();
              if (data.output !== undefined) {
                setNodes(prev => prev.map(n =>
                  n.id === editingNode.id ? { ...n, output: data.output, status: 'completed' } : n
                ));
                setEditingNode(prev => prev ? { ...prev, output: data.output, status: 'completed' } : null);
              }
              setExecuting(false);
            }}
            disabled={executing}
            className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-2 rounded-lg transition-all cursor-pointer disabled:opacity-40"
          >
            {executing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            执行此节点
          </button>

          {editingNode.error && (
            <div className="text-[10px] text-rose-600 bg-rose-50 p-2 rounded border border-rose-200">
              ❌ {editingNode.error}
            </div>
          )}
        </div>
      )}

      {/* Top Toolbar */}
      <div className="absolute top-3 right-3 flex items-center gap-2 z-20">
        <button
          onClick={saveWorkflow}
          disabled={saving}
          className="flex items-center gap-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-3 py-1.5 rounded-lg shadow-sm hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-40"
        >
          <Save className="w-3.5 h-3.5" /> {saving ? '保存中...' : '保存'}
        </button>
        <button
          onClick={executeWorkflow}
          disabled={executing || nodes.length === 0}
          className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-4 py-1.5 rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-40"
        >
          {executing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
          执行流程
        </button>
      </div>
    </div>
  );
}
