import React, { useState, useEffect, useRef } from 'react';
import { Plus, XCircle, Loader2, Sparkles, Save, Upload, Zap, FileText, Trash2 } from 'lucide-react';
import { StoryFlowNodeType, StoryFlowNode, StoryFlowEdge, AttributeType, NodeStatus, UploadedFile } from '../types/storyFlow';

const ATTRIBUTE_TYPES: AttributeType[] = ['style', 'characters', 'background', 'map', 'worldview', 'timeline', 'plot', 'settings'];
const ATTRIBUTE_LABELS: Record<AttributeType, string> = {
  style: '风格', characters: '人物', background: '背景', map: '地图',
  worldview: '世界观', timeline: '时间线', plot: '情节', settings: '设定'
};
const ATTRIBUTE_COLORS: Record<AttributeType, string> = {
  style: 'bg-pink-100 text-pink-700', characters: 'bg-blue-100 text-blue-700',
  background: 'bg-green-100 text-green-700', map: 'bg-amber-100 text-amber-700',
  worldview: 'bg-purple-100 text-purple-700', timeline: 'bg-indigo-100 text-indigo-700',
  plot: 'bg-rose-100 text-rose-700', settings: 'bg-teal-100 text-teal-700'
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function StoryWorkflow({ runId, runTitle }: { runId: string; runTitle: string }) {
  const [nodes, setNodes] = useState<StoryFlowNode[]>([]);
  const [edges, setEdges] = useState<StoryFlowEdge[]>([]);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{ nodeId: string; attr: AttributeType | 'data' } | null>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [editingNode, setEditingNode] = useState<StoryFlowNode | null>(null);
  const [executing, setExecuting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [parsingNodeId, setParsingNodeId] = useState<string | null>(null);
  const [parsingAttrIdx, setParsingAttrIdx] = useState<number>(-1);
  const [expandedAttr, setExpandedAttr] = useState<AttributeType | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  // Load
  useEffect(() => {
    fetch(`/api/story/runs/${runId}/workflow`).then(r => r.json()).then(d => {
      if (d.nodes) setNodes(d.nodes);
      if (d.edges) setEdges(d.edges);
    }).catch(() => {});
  }, [runId]);

  // Auto-save
  useEffect(() => {
    const t = setTimeout(() => { if (nodes.length || edges.length) saveWorkflow(); }, 1000);
    return () => clearTimeout(t);
  }, [nodes, edges]);

  const saveWorkflow = async () => {
    setSaving(true);
    await fetch(`/api/story/runs/${runId}/workflow`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodes, edges })
    });
    setSaving(false);
  };

  // Sync editingNode when nodes change
  useEffect(() => {
    if (editingNode) {
      const updated = nodes.find(n => n.id === editingNode.id);
      if (updated) setEditingNode(updated);
    }
  }, [nodes, editingNode?.id]);

  // Add node
  const addNode = (type: StoryFlowNodeType) => {
    const id = `node-${Date.now()}`;
    const newN: StoryFlowNode = {
      id, type, x: 100 + Math.random() * 300, y: 100 + Math.random() * 200,
      status: 'pending', files: [], urls: [], uploadedFiles: [],
      projectTitle: type === 'project' ? runTitle : undefined,
      projectTheme: type === 'project' ? '' : undefined,
      workingDir: type === 'project' ? 'assets' : undefined,
      generateType: type === 'generate' ? 'chapter_outline' as any : undefined,
    };
    setNodes(p => [...p, newN]);
  };

  const removeNode = (id: string) => {
    setNodes(p => p.filter(n => n.id !== id));
    setEdges(p => p.filter(e => e.fromNode !== id && e.toNode !== id));
    setSelectedNode(null);
    if (editingNode?.id === id) setEditingNode(null);
  };

  // Connect: output attr → input attr (same type or 'data')
  const startConnect = (nodeId: string, attr: AttributeType | 'data') => setConnectingFrom({ nodeId, attr });

  const completeConnect = (nodeId: string, attr: AttributeType | 'data') => {
    if (!connectingFrom || connectingFrom.nodeId === nodeId) return;
    const fromAttr = connectingFrom.attr;
    if (fromAttr !== 'data' && attr !== 'data' && fromAttr !== attr) return;
    // Check for existing edge with same from/to AND same attribute pair
    const exists = edges.some(e =>
      e.fromNode === connectingFrom.nodeId && e.toNode === nodeId &&
      (!e.fromAttr || e.fromAttr === fromAttr) && (!e.toAttr || e.toAttr === attr)
    );
    if (exists) { setConnectingFrom(null); return; }
    setEdges(p => [...p, { id: `e-${Date.now()}`, fromNode: connectingFrom!.nodeId, toNode: nodeId, fromAttr, toAttr: attr }]);
    setConnectingFrom(null);
  };

  // Drag
  const handleNodeDown = (id: string, e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const n = nodes.find(x => x.id === id);
    if (!n) return;
    setDragging(id); setDragOffset({ x: e.clientX - n.x, y: e.clientY - n.y });
  };
  useEffect(() => {
    if (!dragging) return;
    const mm = (e: MouseEvent) => { e.preventDefault(); setNodes(p => p.map(n => n.id === dragging ? { ...n, x: e.clientX - dragOffset.x, y: e.clientY - dragOffset.y } : n)); };
    const mu = () => setDragging(null);
    document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
    return () => { document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); };
  }, [dragging, dragOffset]);

  useEffect(() => {
    const mm = (e: MouseEvent) => { if (canvasRef.current) { const r = canvasRef.current.getBoundingClientRect(); setMousePos({ x: e.clientX - r.left, y: e.clientY - r.top }); } };
    window.addEventListener('mousemove', mm); return () => window.removeEventListener('mousemove', mm);
  }, []);

  // Delete selected edge with keyboard
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEdgeId && !editingNode) {
        e.preventDefault();
        setEdges(p => p.filter(er => er.id !== selectedEdgeId));
        setSelectedEdgeId(null);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedEdgeId, editingNode]);

  // File upload handler
  const handleFileUpload = async (nodeId: string, fileList: FileList) => {
    setUploadingFile(true);
    try {
      const uploadedFiles: UploadedFile[] = [];
      for (const file of Array.from(fileList)) {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch('/api/story/upload', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.success) uploadedFiles.push(data.file);
      }
      setNodes(p => p.map(n => n.id === nodeId ? { ...n, uploadedFiles: [...(n.uploadedFiles || []), ...uploadedFiles] } : n));
    } finally {
      setUploadingFile(false);
    }
  };

  const removeUploadedFile = (nodeId: string, fileId: string) => {
    setNodes(p => p.map(n => n.id === nodeId ? { ...n, uploadedFiles: (n.uploadedFiles || []).filter(f => f.id !== fileId) } : n));
  };

  // Parse reference — per-attribute sequential LLM calls
  const parseReference = async (node: StoryFlowNode) => {
    const uploadedContent = (node.uploadedFiles || []).map(f => f.textContent).join('\n\n');
    const pastedContent = (node.files || []).join('\n\n');
    let urlContent = '';

    if (node.urls?.length) {
      for (const url of node.urls) {
        const res = await fetch('/api/story/fetch-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
        const d = await res.json();
        if (d.content) urlContent += d.content + '\n\n';
      }
    }

    const content = `${uploadedContent}\n\n${pastedContent}\n\n${urlContent}`.trim();
    if (!content) return;

    setExecuting(true);
    setParsingNodeId(node.id);
    setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'running' as NodeStatus } : n));

    const parsedData: Partial<Record<AttributeType, string>> = {};

    try {
      for (let i = 0; i < ATTRIBUTE_TYPES.length; i++) {
        const attr = ATTRIBUTE_TYPES[i];
        setParsingAttrIdx(i);
        setNodes(p => p.map(n => n.id === node.id ? {
          ...n,
          parsingProgress: { current: i, total: ATTRIBUTE_TYPES.length, attr }
        } : n));

        const res = await fetch('/api/story/parse-attribute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            textContent: content.slice(0, 20000),
            attribute: attr,
            context: Object.fromEntries(Object.entries(parsedData).filter(([, v]) => v))
          })
        });
        const data = await res.json();
        if (data.content) {
          parsedData[attr] = data.content;
        }
      }

      const fullParsed = {
        style: parsedData.style || '',
        characters: parsedData.characters || '',
        background: parsedData.background || '',
        map: parsedData.map || '',
        worldview: parsedData.worldview || '',
        timeline: parsedData.timeline || '',
        plot: parsedData.plot || '',
        settings: parsedData.settings || '',
        fullContent: content.slice(0, 5000)
      };

      setNodes(p => p.map(n => n.id === node.id ? {
        ...n, status: 'completed' as NodeStatus, parsedData: fullParsed, parsingProgress: undefined
      } : n));
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? {
        ...n, status: 'failed' as NodeStatus, error: e.message, parsingProgress: undefined
      } : n));
    }
    setParsingNodeId(null);
    setParsingAttrIdx(-1);
    setExecuting(false);
  };

  // Execute generate/chapter
  const executeNode = async (node: StoryFlowNode) => {
    setExecuting(true);
    setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'running' as NodeStatus } : n));
    try {
      const inputEdges = edges.filter(e => e.toNode === node.id);
      let input = '';
      for (const edge of inputEdges) {
        const src = nodes.find(n => n.id === edge.fromNode);
        if (src?.parsedData) input += JSON.stringify(src.parsedData) + '\n';
        if (src?.attributeContent) input += src.attributeContent + '\n';
        if (src?.projectTitle) input += `标题: ${src.projectTitle}\n主题: ${src.projectTheme}\n`;
      }
      if (!input) input = node.attributeContent || runTitle;

      if (node.type === 'generate') {
        const res = await fetch('/api/story/generate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: node.generateType || 'chapter_outline', input })
        });
        const data = await res.json();
        if (data.output) {
          setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'completed' as NodeStatus, generatedContent: data.output } : n));
          setEditingNode(prev => prev?.id === node.id ? { ...prev, status: 'completed' as NodeStatus, generatedContent: data.output } : null);
        }
      } else if (node.type === 'chapter') {
        const res = await fetch('/api/story/generate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'chapter', input })
        });
        const data = await res.json();
        if (data.output) {
          const fn = `chapter_${String(node.chapterNumber || 1).padStart(2, '0')}.md`;
          await fetch('/api/story/save-chapter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: data.output, filename: fn, workingDir: 'assets' }) });
          setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'draft' as NodeStatus, chapterContent: data.output, localPath: `assets/${fn}` } : n));
          setEditingNode(prev => prev?.id === node.id ? { ...prev, status: 'draft' as NodeStatus, chapterContent: data.output, localPath: `assets/${fn}` } : null);
        }
      } else {
        setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'completed' as NodeStatus } : n));
      }
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'failed' as NodeStatus, error: e.message } : n));
    }
    setExecuting(false);
  };

  // ─── Render ─────────────────────────────────────────────────────────────

  const getNodePorts = (node: StoryFlowNode) => {
    if (node.type === 'reference' && node.parsedData) return { outputs: ATTRIBUTE_TYPES };
    if (node.type === 'reference') return { outputs: ['data'] };
    if (node.type === 'attribute') return { inputs: ATTRIBUTE_TYPES, outputs: ATTRIBUTE_TYPES };
    if (node.type === 'project') return { inputs: ATTRIBUTE_TYPES, outputs: ['data'] };
    if (node.type === 'generate') return { inputs: ['data'], outputs: ['result'] };
    if (node.type === 'chapter') return { inputs: ['data'], outputs: ['md'] };
    if (node.type === 'output') return { inputs: ['md'] };
    return {};
  };

  const getNodeHeight = (node: StoryFlowNode) => {
    const base = 80;
    if (node.type === 'reference' && node.parsedData) return base + ATTRIBUTE_TYPES.length * 18;
    if (node.parsedData) return base + ATTRIBUTE_TYPES.length * 24;
    return base;
  };

  // Calculate the Y position of a specific attribute port on a node
  const getAttrPortY = (node: StoryFlowNode, attr?: AttributeType | 'data'): number => {
    if (!node || typeof attr !== 'string' || attr === 'data') {
      return node ? node.y + getNodeHeight(node) / 2 : 0;
    }

    const idx = ATTRIBUTE_TYPES.indexOf(attr);
    if (idx < 0) return node.y + getNodeHeight(node) / 2;

    const baseY = node.y;

    if (node.type === 'reference' && node.parsedData) {
      // Header: 36px, content padding: 8px top, summary line: 16px, attrs start after
      // Each attr row = 18px (space-y-0.5) + ~6px text height = 24px visual
      return baseY + 36 + 8 + 16 + idx * 24 + 10;
    }

    if (node.type === 'attribute') {
      // Header: 36px, content padding: 8px top
      // Each attr row = 24px visual (space-y-1 + row content)
      return baseY + 36 + 8 + idx * 24 + 12;
    }

    if (node.type === 'project') {
      // Header: 36px, content padding: 8px top, title line: 16px
      return baseY + 36 + 8 + 16 + idx * 24 + 12;
    }

    return baseY + getNodeHeight(node) / 2;
  };

  // Get the edge color based on connected attribute
  const getEdgeColor = (edge: any): string => {
    const attr = edge.fromAttr || edge.toAttr;
    if (attr && attr !== 'data' && ATTRIBUTE_COLORS[attr as AttributeType]) {
      // Extract the text color class and convert to a hex color
      const colorClass = ATTRIBUTE_COLORS[attr as AttributeType].split(' ')[1];
      const colorMap: Record<string, string> = {
        'text-pink-700': '#be185d', 'text-blue-700': '#1d4ed8',
        'text-green-700': '#15803d', 'text-amber-700': '#b45309',
        'text-purple-700': '#7c3aed', 'text-indigo-700': '#4338ca',
        'text-rose-700': '#be123c', 'text-teal-700': '#0f766e',
      };
      return colorMap[colorClass] || '#64748b';
    }
    return '#64748b'; // default slate-500
  };

  const hasContent = (node: StoryFlowNode) => {
    return (node.uploadedFiles?.length || 0) > 0 || (node.files?.length || 0) > 0 || (node.urls?.length || 0) > 0;
  };

  return (
    <div className="flex h-[calc(100vh-200px)]">
      {/* Palette */}
      <div className="w-48 bg-white border-r border-slate-200 p-3 space-y-3 overflow-y-auto">
        <h3 className="text-xs font-bold text-slate-700 uppercase flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> 节点</h3>
        {[
          { type: 'reference' as StoryFlowNodeType, icon: '📚', label: '参考资料', desc: '文件上传/粘贴' },
          { type: 'attribute' as StoryFlowNodeType, icon: '📋', label: '中间值', desc: '属性处理' },
          { type: 'project' as StoryFlowNodeType, icon: '📖', label: '小说项目', desc: '汇总输入' },
          { type: 'generate' as StoryFlowNodeType, icon: '⚡', label: '生成', desc: '大纲/时间线' },
          { type: 'chapter' as StoryFlowNodeType, icon: '📝', label: '章节', desc: '章节正文' },
          { type: 'output' as StoryFlowNodeType, icon: '📄', label: '输出', desc: 'MD 文件' },
        ].map(t => (
          <button key={t.type} onClick={() => addNode(t.type)} className="w-full text-left p-2 rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 transition-all cursor-pointer">
            <div className="flex items-center gap-2"><span className="text-lg">{t.icon}</span><div><div className="text-xs font-bold text-slate-800">{t.label}</div><div className="text-[9px] text-slate-500">{t.desc}</div></div></div>
          </button>
        ))}
      </div>

      {/* Canvas */}
      <div ref={canvasRef} className="flex-1 relative overflow-hidden canvas-bg bg-slate-50" onClick={() => { setSelectedNode(null); setSelectedEdgeId(null); setConnectingFrom(null); }}>
        <div className="absolute inset-0 opacity-10" style={{ backgroundImage: 'radial-gradient(circle, #94a3b8 1px, transparent 1px)', backgroundSize: '20px 20px' }} />

        {/* Edges */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none">
          <defs>
            <marker id="dot-start" markerWidth="6" markerHeight="6" refX="3" refY="3">
              <circle cx="3" cy="3" r="3" fill="#94a3b8" />
            </marker>
            <marker id="dot-end" markerWidth="6" markerHeight="6" refX="3" refY="3">
              <circle cx="3" cy="3" r="3" fill="#94a3b8" />
            </marker>
          </defs>
          {edges.map(edge => {
            const from = nodes.find(n => n.id === edge.fromNode);
            const to = nodes.find(n => n.id === edge.toNode);
            if (!from || !to) return null;

            // Use per-attribute Y positions if available
            const fromY = getAttrPortY(from, (edge as any).fromAttr);
            const toY = getAttrPortY(to, (edge as any).toAttr);
            const fromX = from.x + 192;
            const toX = to.x;
            const color = getEdgeColor(edge as any);

            // Debug: log edge positions
            if ((edge as any).fromAttr) {
              console.log(`Edge: ${from.type}(${(edge as any).fromAttr}) fromY=${fromY} → ${to.type}(${(edge as any).toAttr}) toY=${toY}`);
            }

            const isSel = selectedEdgeId === edge.id;

            return (
              <g key={edge.id}>
                {/* Invisible wide path for clicking */}
                <path
                  d={`M ${fromX} ${fromY} C ${(fromX + toX) / 2} ${fromY}, ${(fromX + toX) / 2} ${toY}, ${toX} ${toY}`}
                  stroke="transparent" strokeWidth="14" fill="none"
                  className="cursor-pointer"
                  onClick={(e) => { e.stopPropagation(); setSelectedEdgeId(isSel ? null : edge.id); }}
                />
                {/* Visible curve */}
                <path
                  d={`M ${fromX} ${fromY} C ${(fromX + toX) / 2} ${fromY}, ${(fromX + toX) / 2} ${toY}, ${toX} ${toY}`}
                  fill="none" stroke={isSel ? "#1e293b" : color} strokeWidth={isSel ? 3 : 2}
                  opacity={isSel ? 1 : 0.6} pointerEvents="none"
                />
                {/* Start dot */}
                <circle cx={fromX} cy={fromY} r={isSel ? 5 : 4} fill={color} opacity={isSel ? 1 : 0.8} pointerEvents="none" />
                {/* End dot */}
                <circle cx={toX} cy={toY} r={isSel ? 5 : 4} fill={color} opacity={isSel ? 1 : 0.8} pointerEvents="none" />
                {/* Delete button on selected */}
                {isSel && (
                  <g onClick={(e) => { e.stopPropagation(); setEdges(p => p.filter(er => er.id !== edge.id)); setSelectedEdgeId(null); }}>
                    <rect x={(fromX + toX) / 2 - 8} y={(fromY + toY) / 2 - 8} width="16" height="16" rx="8" fill="#f43f5e" opacity="0.9" />
                    <text x={(fromX + toX) / 2} y={(fromY + toY) / 2 + 5} textAnchor="middle" fill="white" fontSize="12" fontWeight="bold" pointerEvents="none">×</text>
                  </g>
                )}
              </g>
            );
          })}
          {connectingFrom && (() => {
            const from = nodes.find(n => n.id === connectingFrom.nodeId);
            if (!from) return null;
            const fromY = getAttrPortY(from, connectingFrom.attr);
            return <path d={`M ${from.x + 192} ${fromY} C ${(from.x + 192 + mousePos.x) / 2} ${fromY}, ${(from.x + 192 + mousePos.x) / 2} ${mousePos.y}, ${mousePos.x} ${mousePos.y}`} fill="none" stroke="#f43f5e" strokeWidth="2" strokeDasharray="4,4" />;
          })()}
        </svg>

        {/* Nodes */}
        {nodes.map(node => {
          const isSelected = selectedNode === node.id;
          const isEditing = editingNode?.id === node.id;
          const hasParsedData = !!node.parsedData;

          return (
            <div key={node.id}
              className={`absolute w-48 rounded-xl border-2 shadow-lg select-none ${
                node.status === 'completed' ? 'border-emerald-300 bg-white' :
                node.status === 'running' ? 'border-blue-400 bg-blue-50/80' :
                node.status === 'failed' ? 'border-rose-300 bg-rose-50/80' :
                isSelected ? 'border-slate-900 bg-white' : 'border-slate-200 bg-white'
              }`}
              style={{ left: node.x, top: node.y, zIndex: isSelected || isEditing ? 10 : 1 }}
              onMouseDown={(e) => handleNodeDown(node.id, e)}
              onClick={(e) => { e.stopPropagation(); setSelectedNode(node.id); }}
              onDoubleClick={() => setEditingNode(node)}
            >
              {/* Header */}
              <div className="px-3 py-2 flex items-center justify-between border-b border-slate-100">
                <span className="text-xs font-bold text-slate-800">
                  {node.type === 'reference' ? '📚 参考资料' : node.type === 'attribute' ? '📋 中间值' : node.type === 'project' ? '📖 小说项目' : node.type === 'generate' ? '⚡ 生成' : node.type === 'chapter' ? '📝 章节' : '📄 输出'}
                </span>
                <button onClick={(e) => { e.stopPropagation(); removeNode(node.id); }} className="text-slate-400 hover:text-rose-500 cursor-pointer"><XCircle className="w-3.5 h-3.5" /></button>
              </div>

              {/* Content */}
              <div className="px-3 py-2">
                {node.type === 'reference' && (
                  <div className="space-y-1">
                    {/* Content summary */}
                    <div className="text-[9px] text-slate-400">
                      {(node.uploadedFiles?.length || 0) > 0 ? `${node.uploadedFiles!.length} 个文件` : `${node.files?.length || 0} 段内容, ${node.urls?.length || 0} 个链接`}
                    </div>

                    {/* Parsing progress */}
                    {node.status === 'running' && node.parsingProgress && (
                      <div className="text-[9px] text-blue-600 font-bold">
                        解析中 {node.parsingProgress.current + 1}/{node.parsingProgress.total} {node.parsingProgress.attr ? ATTRIBUTE_LABELS[node.parsingProgress.attr] : ''}
                      </div>
                    )}

                    {/* Parsed attributes + per-attribute output ports */}
                    {hasParsedData && node.parsedData && (
                      <div className="space-y-0.5 mt-1">
                        {ATTRIBUTE_TYPES.map(attr => (
                          <div key={attr} className="flex items-start gap-1.5 justify-between">
                            <div className="flex items-start gap-1.5 flex-1 min-w-0">
                              <span className={`text-[8px] px-1 py-0.5 rounded font-bold shrink-0 ${ATTRIBUTE_COLORS[attr]}`}>{ATTRIBUTE_LABELS[attr]}</span>
                              <span className="text-[8px] text-slate-600 truncate">
                                {node.parsedData![attr] ? (node.parsedData[attr].length > 60 ? node.parsedData[attr].slice(0, 60) + '…' : node.parsedData[attr]) : '—'}
                              </span>
                            </div>
                            {/* Per-attribute output port (colored dot) */}
                            <button
                              className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 hover:scale-125 transition-transform cursor-crosshair ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').split(' ')[1].replace('700', '400')}`}
                              title={`连接: ${ATTRIBUTE_LABELS[attr]}`}
                              onClick={(e) => { e.stopPropagation(); startConnect(node.id, attr); }}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Error */}
                    {node.error && <div className="text-[9px] text-rose-600">{node.error}</div>}
                  </div>
                )}

                {node.type === 'attribute' && (
                  <div className="space-y-1">
                    {ATTRIBUTE_TYPES.map(attr => (
                      <div key={attr} className="flex items-center justify-between">
                        {/* Input port (left) */}
                        <div className="flex items-center gap-1.5 flex-1">
                          <button className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 hover:scale-125 transition-transform cursor-crosshair ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').split(' ')[1].replace('700', '400')}`} onClick={(e) => { e.stopPropagation(); completeConnect(node.id, attr); }} />
                          <span className={`text-[9px] px-1.5 py-0.5 rounded ${ATTRIBUTE_COLORS[attr]}`}>{ATTRIBUTE_LABELS[attr]}</span>
                        </div>
                        {/* Output port (right) */}
                        <button className="w-3 h-3 rounded-full border-2 border-slate-300 hover:border-emerald-500 cursor-crosshair" onClick={(e) => { e.stopPropagation(); startConnect(node.id, attr); }} />
                      </div>
                    ))}
                  </div>
                )}

                {node.type === 'project' && (
                  <div className="space-y-1">
                    <div className="text-[9px] text-slate-500">{node.projectTitle}</div>
                    {ATTRIBUTE_TYPES.map(attr => (
                      <div key={attr} className="flex items-center gap-1.5">
                        {/* Input port (left) */}
                        <button className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 hover:scale-125 transition-transform cursor-crosshair ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').split(' ')[1].replace('700', '400')}`} onClick={(e) => { e.stopPropagation(); completeConnect(node.id, attr); }} />
                        <span className={`text-[9px] px-1.5 py-0.5 rounded ${ATTRIBUTE_COLORS[attr]}`}>{ATTRIBUTE_LABELS[attr]}</span>
                      </div>
                    ))}
                  </div>
                )}

                {(node.type === 'generate' || node.type === 'chapter') && (
                  <div className="text-[9px] text-slate-500">
                    {node.status === 'completed' ? '✅ 完成' : node.status === 'failed' ? '❌ 失败' : '待执行'}
                  </div>
                )}
              </div>

              {/* Footer: execute button */}
              <div className="px-3 pb-2">
                {node.type === 'reference' && (
                  <button onClick={(e) => { e.stopPropagation(); parseReference(node); }} disabled={executing || !hasContent(node)}
                    className="w-full flex items-center justify-center gap-1 bg-purple-600 hover:bg-purple-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-all cursor-pointer disabled:opacity-40">
                    {parsingNodeId === node.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />} 解析
                  </button>
                )}
                {(node.type === 'generate' || node.type === 'chapter') && (
                  <button onClick={(e) => { e.stopPropagation(); executeNode(node); }} disabled={executing}
                    className="w-full flex items-center justify-center gap-1 bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-all cursor-pointer disabled:opacity-40">
                    {executing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />} 执行
                  </button>
                )}
              </div>

              {/* Output ports (right side) */}
              {node.type === 'attribute' && (
                <div className="absolute -right-2 top-1/2 -translate-y-1/2">
                  <button className="w-4 h-4 rounded-full bg-white border-2 border-blue-400 hover:bg-blue-100 cursor-crosshair" onClick={(e) => { e.stopPropagation(); startConnect(node.id, 'data'); }} />
                </div>
              )}
            </div>
          );
        })}

        {/* Empty */}
        {nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center"><div className="text-center space-y-3"><div className="text-4xl">📚</div><p className="text-sm font-bold text-slate-500">添加参考资料节点开始创作</p></div></div>
        )}
      </div>

      {/* Editor Panel */}
      {editingNode && (
        <div className="w-80 bg-white border-l border-slate-200 p-4 space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800">{editingNode.type === 'reference' ? '📚 参考资料' : editingNode.type === 'project' ? '📖 项目' : editingNode.type === 'chapter' ? '📝 章节' : '编辑'}</h3>
            <button onClick={() => setEditingNode(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><XCircle className="w-4 h-4" /></button>
          </div>

          {/* Reference Editor */}
          {editingNode.type === 'reference' && (
            <div className="space-y-3">
              {/* File Upload */}
              <div>
                <label className="text-[10px] text-slate-500 font-bold uppercase">上传文件</label>
                <input ref={fileInputRef} type="file" multiple accept=".txt,.md,.pdf,.doc,.docx" className="hidden"
                  onChange={(e) => { if (e.target.files) handleFileUpload(editingNode.id, e.target.files); e.target.value = ''; }} />
                <div
                  className="mt-1 border-2 border-dashed border-slate-200 hover:border-purple-400 rounded-lg p-4 text-center cursor-pointer transition-colors"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files) handleFileUpload(editingNode.id, e.dataTransfer.files); }}
                >
                  <Upload className="w-4 h-4 mx-auto mb-1 text-slate-400" />
                  <div className="text-[10px] text-slate-500">点击或拖拽上传</div>
                  <div className="text-[9px] text-slate-400">TXT / MD / PDF / DOC / DOCX</div>
                </div>
                {uploadingFile && (
                  <div className="flex items-center gap-1 mt-1 text-[10px] text-blue-600">
                    <Loader2 className="w-3 h-3 animate-spin" /> 上传中...
                  </div>
                )}
              </div>

              {/* Uploaded files list */}
              {editingNode.uploadedFiles && editingNode.uploadedFiles.length > 0 && (
                <div>
                  <label className="text-[10px] text-slate-500 font-bold uppercase">已上传文件 ({editingNode.uploadedFiles.length})</label>
                  <div className="space-y-1 mt-1">
                    {editingNode.uploadedFiles.map(f => (
                      <div key={f.id} className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="text-[10px] text-slate-700 truncate">{f.name}</span>
                          <span className="text-[9px] text-slate-400 shrink-0">{formatFileSize(f.size)}</span>
                        </div>
                        <button onClick={() => removeUploadedFile(editingNode.id, f.id)} className="text-slate-400 hover:text-rose-500 cursor-pointer ml-1 shrink-0">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Paste text */}
              <div>
                <label className="text-[10px] text-slate-500 font-bold uppercase">粘贴文本</label>
                <textarea value={textInput} onChange={(e) => setTextInput(e.target.value)} placeholder="粘贴小说内容..." rows={4}
                  className="w-full bg-slate-50 border border-slate-200 text-xs text-slate-700 p-2 rounded-lg focus:outline-none focus:border-purple-400 resize-none mt-1" />
                <button onClick={() => { if (!textInput) return; setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, files: [...(n.files || []), textInput] } : n)); setTextInput(''); }}
                  className="mt-1 w-full flex items-center justify-center gap-1 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> 添加
                </button>
              </div>

              {/* URL fetch */}
              <div>
                <label className="text-[10px] text-slate-500 font-bold uppercase">URL 抓取</label>
                <div className="flex gap-1.5 mt-1">
                  <input type="url" placeholder="https://..." value={urlInput} onChange={(e) => setUrlInput(e.target.value)} className="flex-1 bg-slate-50 border border-slate-200 text-xs px-2 py-1.5 rounded-lg focus:outline-none focus:border-purple-400" />
                  <button onClick={async () => { if (!urlInput) return; setFetchingUrl(true); try { const r = await fetch('/api/story/fetch-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: urlInput }) }); const d = await r.json(); if (d.content) { setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, urls: [...(n.urls || []), urlInput], files: [...(n.files || []), d.content] } : n)); } } catch {} setFetchingUrl(false); }} disabled={fetchingUrl} className="px-2 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg cursor-pointer disabled:opacity-40">抓取</button>
                </div>
              </div>

              {/* Parsed Results */}
              {editingNode.parsedData && (
                <div>
                  <label className="text-[10px] text-slate-500 font-bold uppercase">解析结果</label>
                  <div className="space-y-1.5 mt-1">
                    {ATTRIBUTE_TYPES.map(attr => {
                      const value = editingNode.parsedData?.[attr] || '';
                      const isExpanded = expandedAttr === attr;
                      const summary = value.length > 120 ? value.slice(0, 120) + '...' : value;

                      return (
                        <div key={attr}>
                          <div className={`flex items-start gap-1.5 px-1.5 py-1 rounded cursor-pointer ${ATTRIBUTE_COLORS[attr]}`} onClick={() => setExpandedAttr(isExpanded ? null : attr)}>
                            <span className="text-[9px] font-bold shrink-0">{ATTRIBUTE_LABELS[attr]}</span>
                            <span className={`text-[9px] flex-1 ${isExpanded ? '' : 'truncate'}`}>
                              {isExpanded ? value : summary}
                            </span>
                          </div>
                          {isExpanded && (
                            <div className="mt-1 space-y-1">
                              <textarea
                                value={value}
                                onChange={(e) => {
                                  const newVal = e.target.value;
                                  setNodes(p => p.map(n => n.id === editingNode.id ? {
                                    ...n, parsedData: { ...n.parsedData!, [attr]: newVal }
                                  } : n));
                                }}
                                rows={6}
                                className="w-full bg-slate-50 border border-slate-200 rounded p-2 text-[10px] whitespace-pre-wrap resize-y focus:outline-none focus:border-purple-400"
                              />
                              <div className="flex gap-1">
                                <button
                                  onClick={async () => {
                                    // Re-parse single attribute
                                    const uploadedContent = (editingNode.uploadedFiles || []).map(f => f.textContent).join('\n\n');
                                    const pastedContent = (editingNode.files || []).join('\n\n');
                                    const content = `${uploadedContent}\n\n${pastedContent}`.trim();
                                    if (!content) return;
                                    const res = await fetch('/api/story/parse-attribute', {
                                      method: 'POST',
                                      headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify({ textContent: content.slice(0, 20000), attribute: attr })
                                    });
                                    const data = await res.json();
                                    if (data.content) {
                                      setNodes(p => p.map(n => n.id === editingNode.id ? {
                                        ...n, parsedData: { ...n.parsedData!, [attr]: data.content }
                                      } : n));
                                    }
                                  }}
                                  className="text-[9px] text-purple-600 hover:text-purple-700 font-bold cursor-pointer"
                                >
                                  重新解析
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Project Editor */}
          {editingNode.type === 'project' && (
            <div className="space-y-3">
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">标题</label>
                <input value={editingNode.projectTitle || ''} onChange={(e) => { setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, projectTitle: e.target.value } : n)); setEditingNode(prev => prev ? { ...prev, projectTitle: e.target.value } : null); }} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1" />
              </div>
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">主题</label>
                <textarea value={editingNode.projectTheme || ''} onChange={(e) => { setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, projectTheme: e.target.value } : n)); setEditingNode(prev => prev ? { ...prev, projectTheme: e.target.value } : null); }} placeholder="描述..." rows={3} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1 resize-none" />
              </div>
            </div>
          )}

          {/* Chapter Editor */}
          {editingNode.type === 'chapter' && (
            <div className="space-y-3">
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">章节号</label>
                <input type="number" value={editingNode.chapterNumber || 1} onChange={(e) => { setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, chapterNumber: parseInt(e.target.value) } : n)); setEditingNode(prev => prev ? { ...prev, chapterNumber: parseInt(e.target.value) } : null); }} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1" />
              </div>
              {editingNode.chapterContent && (
                <div><label className="text-[10px] text-slate-500 font-bold uppercase">内容</label>
                  <div className="bg-slate-50 border border-slate-200 p-2 rounded mt-1 max-h-[200px] overflow-y-auto"><pre className="text-[10px] whitespace-pre-wrap">{editingNode.chapterContent}</pre></div>
                </div>
              )}
            </div>
          )}

          {/* Execute */}
          {(editingNode.type === 'generate' || editingNode.type === 'chapter') && (
            <button onClick={() => executeNode(editingNode)} disabled={executing} className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-2 rounded-lg cursor-pointer disabled:opacity-40">
              {executing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} 执行
            </button>
          )}
        </div>
      )}

      {/* Toolbar */}
      <div className="absolute top-3 right-3 flex items-center gap-2 z-20">
        <button onClick={saveWorkflow} disabled={saving} className="flex items-center gap-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"><Save className="w-3.5 h-3.5" /> {saving ? '保存中...' : '保存'}</button>
      </div>
    </div>
  );
}
