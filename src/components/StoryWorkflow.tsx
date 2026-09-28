import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Plus, XCircle, Loader2, Sparkles, Save, Upload, Zap, FileText, Trash2, Play, LayoutGrid, Undo2, Redo2, ZoomIn, ZoomOut, Maximize2, RotateCcw } from 'lucide-react';
import { StoryFlowNodeType, StoryFlowNode, StoryFlowEdge, AttributeType, NodeStatus, UploadedFile } from '../types/storyFlow';
import WorkingDirInput from './WorkingDirInput';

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
const ATTRIBUTE_HEX_COLORS: Record<AttributeType, string> = {
  style: '#be185d', characters: '#1d4ed8', background: '#15803d', map: '#b45309',
  worldview: '#7c3aed', timeline: '#4338ca', plot: '#be123c', settings: '#0f766e'
};

const ATTRIBUTE_PROMPTS: Record<AttributeType, string> = {
  style: '请根据上游参考内容的风格特征，结合以下补充要求，生成精炼的风格描述：',
  characters: '请根据上游参考内容的人物设定，结合以下补充要求，生成人物描述：',
  background: '请根据上游参考内容的背景设定，结合以下补充要求，生成背景描述：',
  map: '请根据上游参考内容的地理信息，结合以下补充要求，生成地图/场景描述：',
  worldview: '请根据上游参考内容的规则体系，结合以下补充要求，生成世界观描述：',
  timeline: '请根据上游参考内容的事件顺序，结合以下补充要求，生成时间线描述：',
  plot: '请根据上游参考内容的情节概要，结合以下补充要求，生成情节描述：',
  settings: '请根据上游参考内容的特殊设定，结合以下补充要求，生成特殊设定描述：',
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const NODE_TYPE_ORDER: StoryFlowNodeType[] = ['reference', 'attribute', 'project', 'generate', 'chapter', 'output'];
const MAX_HISTORY = 50;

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
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);

  // Canvas transform
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });

  // History for undo/redo
  const [history, setHistory] = useState<{ nodes: StoryFlowNode[]; edges: StoryFlowEdge[] }[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  // Port refs for accurate connection positioning
  const portRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  // ── History Management ──────────────────────────────────────────────

  const pushHistory = useCallback(() => {
    setHistory(prev => {
      const newHistory = [...prev.slice(0, historyIndex + 1), { nodes: JSON.parse(JSON.stringify(nodes)), edges: JSON.parse(JSON.stringify(edges)) }];
      return newHistory.slice(-MAX_HISTORY);
    });
    setHistoryIndex(prev => Math.min(prev + 1, MAX_HISTORY - 1));
  }, [nodes, edges, historyIndex]);

  const undo = useCallback(() => {
    if (historyIndex <= 0) return;
    const prev = history[historyIndex - 1];
    setNodes(prev.nodes);
    setEdges(prev.edges);
    setHistoryIndex(prev => prev - 1);
  }, [history, historyIndex]);

  const redo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    const next = history[historyIndex + 1];
    setNodes(next.nodes);
    setEdges(next.edges);
    setHistoryIndex(prev => prev + 1);
  }, [history, historyIndex]);

  // Initial history push after load
  useEffect(() => {
    if (nodes.length > 0 && history.length === 0) {
      setHistory([{ nodes: JSON.parse(JSON.stringify(nodes)), edges: JSON.parse(JSON.stringify(edges)) }]);
      setHistoryIndex(0);
    }
  }, [nodes.length]);

  // ─── Load / Save ─────────────────────────────────────────────────────

  useEffect(() => {
    fetch(`/api/story/runs/${runId}/workflow`).then(r => r.json()).then(d => {
      if (d.nodes) setNodes(d.nodes);
      if (d.edges) setEdges(d.edges);
    }).catch(() => {});
  }, [runId]);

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

  useEffect(() => {
    if (editingNode) {
      const updated = nodes.find(n => n.id === editingNode.id);
      if (updated) setEditingNode(updated);
    }
  }, [nodes, editingNode?.id]);

  // ── Node Operations ─────────────────────────────────────────────────

  const addNode = (type: StoryFlowNodeType) => {
    pushHistory();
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
    pushHistory();
    setNodes(p => p.filter(n => n.id !== id));
    setEdges(p => p.filter(e => e.fromNode !== id && e.toNode !== id));
    setSelectedNode(null);
    if (editingNode?.id === id) setEditingNode(null);
  };

  // ─── Connection ──────────────────────────────────────────────────────

  const startConnect = (nodeId: string, attr: AttributeType | 'data') => setConnectingFrom({ nodeId, attr });

  const completeConnect = (nodeId: string, attr: AttributeType | 'data') => {
    if (!connectingFrom || connectingFrom.nodeId === nodeId) return;
    const fromAttr = connectingFrom.attr;
    if (fromAttr !== 'data' && attr !== 'data' && fromAttr !== attr) return;
    const exists = edges.some(e =>
      e.fromNode === connectingFrom.nodeId && e.toNode === nodeId &&
      (!e.fromAttr || e.fromAttr === fromAttr) && (!e.toAttr || e.toAttr === attr)
    );
    if (exists) { setConnectingFrom(null); return; }
    pushHistory();
    setEdges(p => [...p, { id: `e-${Date.now()}`, fromNode: connectingFrom!.nodeId, toNode: nodeId, fromAttr, toAttr: attr }]);
    setConnectingFrom(null);
  };

  // ─── Drag ────────────────────────────────────────────────────────────

  const handleNodeDown = (id: string, e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const n = nodes.find(x => x.id === id);
    if (!n) return;
    setDragging(id); setDragOffset({ x: e.clientX - n.x, y: e.clientY - n.y });
  };

  useEffect(() => {
    if (!dragging) return;
    const mm = (e: MouseEvent) => {
      e.preventDefault();
      setNodes(p => p.map(n => n.id === dragging ? { ...n, x: e.clientX - dragOffset.x, y: e.clientY - dragOffset.y } : n));
    };
    const mu = () => { pushHistory(); setDragging(null); };
    document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
    return () => { document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); };
  }, [dragging, dragOffset]);

  useEffect(() => {
    const mm = (e: MouseEvent) => { if (canvasRef.current) { const r = canvasRef.current.getBoundingClientRect(); setMousePos({ x: e.clientX - r.left, y: e.clientY - r.top }); } };
    window.addEventListener('mousemove', mm); return () => window.removeEventListener('mousemove', mm);
  }, []);

  // ─── Canvas Pan/Zoom ─────────────────────────────────────────────────

  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    // Only pan if clicking on empty canvas (not on a node)
    if ((e.target as HTMLElement).closest('[data-node]')) return;
    setPanning(true);
    setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  useEffect(() => {
    if (!panning) return;
    const mm = (e: MouseEvent) => { e.preventDefault(); setPan({ x: e.clientX - panStart.x, y: e.clientY - panStart.y }); };
    const mu = () => setPanning(false);
    document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
    return () => { document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); };
  }, [panning, panStart]);

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 0.9 : 1.1;
      setZoom(z => Math.min(2, Math.max(0.3, z * delta)));
    }
  };

  // ─── Keyboard ────────────────────────────────────────────────────────

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (editingNode) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEdgeId) {
        e.preventDefault();
        pushHistory();
        setEdges(p => p.filter(er => er.id !== selectedEdgeId));
        setSelectedEdgeId(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && e.shiftKey) { e.preventDefault(); redo(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedEdgeId, editingNode, undo, redo]);

  // ─── File Upload ─────────────────────────────────────────────────────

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
      pushHistory();
      setNodes(p => p.map(n => n.id === nodeId ? { ...n, uploadedFiles: [...(n.uploadedFiles || []), ...uploadedFiles] } : n));
    } finally {
      setUploadingFile(false);
    }
  };

  const removeUploadedFile = (nodeId: string, fileId: string) => {
    pushHistory();
    setNodes(p => p.map(n => n.id === nodeId ? { ...n, uploadedFiles: (n.uploadedFiles || []).filter(f => f.id !== fileId) } : n));
  };

  // ─── Parse Reference ────────────────────────────────────────────────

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
    const failedAttrs: AttributeType[] = [];

    try {
      for (let i = 0; i < ATTRIBUTE_TYPES.length; i++) {
        const attr = ATTRIBUTE_TYPES[i];
        setParsingAttrIdx(i);
        setNodes(p => p.map(n => n.id === node.id ? { ...n, parsingProgress: { current: i, total: ATTRIBUTE_TYPES.length, attr } } : n));
        try {
          const res = await fetch('/api/story/parse-attribute', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ textContent: content.slice(0, 20000), attribute: attr, context: Object.fromEntries(Object.entries(parsedData).filter(([, v]) => v)) })
          });
          const data = await res.json();
          if (data.content) parsedData[attr] = data.content;
          else failedAttrs.push(attr);
        } catch {
          failedAttrs.push(attr);
        }
      }
      const fullParsed = {
        style: parsedData.style || '', characters: parsedData.characters || '', background: parsedData.background || '',
        map: parsedData.map || '', worldview: parsedData.worldview || '', timeline: parsedData.timeline || '',
        plot: parsedData.plot || '', settings: parsedData.settings || '', fullContent: content.slice(0, 5000),
        _failedAttrs: failedAttrs
      };
      setNodes(p => p.map(n => n.id === node.id ? { ...n, status: failedAttrs.length > 0 && failedAttrs.length === ATTRIBUTE_TYPES.length ? 'failed' as NodeStatus : 'completed' as NodeStatus, parsedData: fullParsed, parsingProgress: undefined, error: failedAttrs.length > 0 ? `${failedAttrs.length} 个属性解析失败` : undefined } : n));
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'failed' as NodeStatus, error: e.message, parsingProgress: undefined } : n));
    }
    setParsingNodeId(null);
    setParsingAttrIdx(-1);
    setExecuting(false);
  };

  // Retry single attribute
  const retryAttribute = async (node: StoryFlowNode, attr: AttributeType) => {
    const uploadedContent = (node.uploadedFiles || []).map(f => f.textContent).join('\n\n');
    const pastedContent = (node.files || []).join('\n\n');
    const content = `${uploadedContent}\n\n${pastedContent}`.trim();
    if (!content) return;
    try {
      const res = await fetch('/api/story/parse-attribute', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ textContent: content.slice(0, 20000), attribute: attr })
      });
      const data = await res.json();
      if (data.content) {
        setNodes(p => p.map(n => n.id === node.id ? {
          ...n, parsedData: { ...n.parsedData!, [attr]: data.content, _failedAttrs: (n.parsedData! as any)._failedAttrs?.filter((a: string) => a !== attr) || [] }
        } : n));
      }
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? { ...n, error: e.message } : n));
    }
  };

  // ─── Execute Node (with attribute-aware data routing) ────────────────

  const executeNode = async (node: StoryFlowNode) => {
    setExecuting(true);
    setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'running' as NodeStatus } : n));
    try {
      const inputEdges = edges.filter(e => e.toNode === node.id);
      let input = '';

      // Attribute-aware data collection
      for (const edge of inputEdges) {
        const src = nodes.find(n => n.id === edge.fromNode);
        if (!src) continue;
        const fromAttr = (edge as any).fromAttr;
        const toAttr = (edge as any).toAttr;

        if (fromAttr && fromAttr !== 'data' && src.parsedData) {
          // Route specific attribute
          const attrValue = src.parsedData[fromAttr as AttributeType];
          if (attrValue) {
            input += `[${ATTRIBUTE_LABELS[fromAttr as AttributeType]}] ${attrValue}\n`;
          }
        } else if (src.parsedData) {
          input += JSON.stringify(src.parsedData) + '\n';
        }
        if (src.attributeContent) input += src.attributeContent + '\n';
        if (src.projectTitle) input += `标题: ${src.projectTitle}\n主题: ${src.projectTheme}\n`;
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

  // Execute attribute node: call server API
  const executeAttribute = async (node: StoryFlowNode, attr: AttributeType) => {
    setExecuting(true);
    setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'running' as NodeStatus } : n));
    try {
      const inputEdges = edges.filter(e => e.toNode === node.id && (e as any).toAttr === attr);
      let upstreamData = '';
      for (const edge of inputEdges) {
        const src = nodes.find(n => n.id === edge.fromNode);
        if (src?.parsedData?.[attr]) upstreamData += `[来自${src.type === 'reference' ? '参考资料' : '上游'}] ${src.parsedData[attr]}\n\n`;
      }
      const userInput = node.attributeContent || '';

      const res = await fetch('/api/story/execute-attribute', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upstreamData, userInput, attribute: attr })
      });
      const data = await res.json();
      if (data.success) {
        setNodes(p => p.map(n => n.id === node.id ? {
          ...n, status: 'completed' as NodeStatus, attributeContent: data.content, attributeType: attr
        } : n));
      } else {
        throw new Error(data.error || '生成失败');
      }
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'failed' as NodeStatus, error: e.message } : n));
    }
    setExecuting(false);
  };

  // Execute project node: generate full novel
  const executeProject = async (node: StoryFlowNode) => {
    setExecuting(true);
    setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'running' as NodeStatus } : n));
    try {
      // Collect all connected attribute data
      const inputEdges = edges.filter(e => e.toNode === node.id);
      const attrData: Partial<Record<AttributeType, string>> = {};
      for (const edge of inputEdges) {
        const src = nodes.find(n => n.id === edge.fromNode);
        const fromAttr = (edge as any).fromAttr;
        if (fromAttr && fromAttr !== 'data' && src?.parsedData?.[fromAttr]) {
          attrData[fromAttr] = src.parsedData[fromAttr];
        } else if (src?.parsedData) {
          Object.assign(attrData, src.parsedData);
        }
      }

      const chapterCount = node.chapterNumber || 10;
      const wordsPerChapter = parseInt(node.projectTheme || '2000') || 2000;

      const res = await fetch('/api/story/execute-project', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attrData, chapterCount, wordsPerChapter, title: node.projectTitle })
      });
      const data = await res.json();
      if (data.success) {
        setNodes(p => p.map(n => n.id === node.id ? {
          ...n, status: 'completed' as NodeStatus,
          generatedContent: data.summary,
          localPath: data.outputPath,
          attributeContent: JSON.stringify(data.outline || []) // Store outline data for export
        } : n));
      } else {
        throw new Error(data.error || '生成失败');
      }
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'failed' as NodeStatus, error: e.message } : n));
    }
    setExecuting(false);
  };

  // Export novel: always re-generate from latest data
  const exportNovel = async (node: StoryFlowNode) => {
    if (!node.localPath) return;
    setExecuting(true);
    setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'running' as NodeStatus } : n));
    try {
      // Collect latest attribute data from connected references
      const inputEdges = edges.filter(e => e.toNode === node.id);
      const attrData: Partial<Record<AttributeType, string>> = {};
      for (const edge of inputEdges) {
        const src = nodes.find(n => n.id === edge.fromNode);
        const fromAttr = (edge as any).fromAttr;
        if (fromAttr && fromAttr !== 'data' && src?.parsedData?.[fromAttr]) {
          attrData[fromAttr] = src.parsedData[fromAttr];
        } else if (src?.parsedData) {
          Object.assign(attrData, src.parsedData);
        }
      }

      // Get outline from stored data (or empty to let server regenerate)
      let outlineData = [];
      try {
        if (node.attributeContent) {
          outlineData = JSON.parse(node.attributeContent);
        }
      } catch {}

      const res = await fetch('/api/story/export-novel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attrData,
          outline: outlineData.length > 0 ? { chapters: outlineData } : undefined,
          chapterCount: node.chapterNumber || 10,
          wordsPerChapter: parseInt(node.projectTheme || '2000') || 2000,
          title: node.projectTitle,
          outputPath: node.localPath
        })
      });
      const data = await res.json();
      if (!res.ok || !data.jobId) throw new Error(data.error || '导出任务创建失败');

      // Poll the background job — chapter generation takes minutes per chapter.
      // 404 exits the loop instead of spinning forever (job evicted/expired);
      // the user can re-export — already-generated chapters are skipped.
      let missedPolls = 0;
      for (;;) {
        await new Promise(r => setTimeout(r, 2000));
        const jobRes = await fetch(`/api/story/export-novel/${data.jobId}`);
        if (!jobRes.ok) {
          missedPolls++;
          if (jobRes.status === 404 || missedPolls >= 5) {
            throw new Error(jobRes.status === 404
              ? '导出任务已失效（可能因服务器重启），请重新导出——已生成的章节会自动跳过'
              : '导出任务查询连续失败，请重新导出');
          }
          continue;
        }
        missedPolls = 0;
        const job = await jobRes.json();

        const progressText = job.status === 'running'
          ? `正在生成第 ${job.currentChapter ?? '…'} 章（已完成 ${job.generatedChapters.length}/${job.totalChapters || '?'}）`
          : job.status === 'completed'
            ? `已生成 ${job.generatedChapters.length}/${job.totalChapters} 章正文 + 大纲，保存在 ${job.outputPath}`
            : `导出失败：${job.error || '未知错误'}`;
        setNodes(p => p.map(n => n.id === node.id ? { ...n, generatedContent: progressText } : n));

        if (job.status === 'completed') {
          setNodes(p => p.map(n => n.id === node.id ? {
            ...n, status: 'completed' as NodeStatus, localPath: job.outputPath, generatedContent: progressText
          } : n));
          return;
        }
        if (job.status === 'failed') throw new Error(job.error || '导出失败');
      }
    } catch (e: any) {
      setNodes(p => p.map(n => n.id === node.id ? { ...n, status: 'failed' as NodeStatus, error: e.message } : n));
    }
    setExecuting(false);
  };

  // ─── Execute All (topological sort) ──────────────────────────────────

  const executeAll = async () => {
    if (executing) return;
    setExecuting(true);

    // Build adjacency for topological sort
    const adj: Record<string, string[]> = {};
    const inDegree: Record<string, number> = {};
    nodes.forEach(n => { adj[n.id] = []; inDegree[n.id] = 0; });
    edges.forEach(e => { adj[e.fromNode]?.push(e.toNode); inDegree[e.toNode]++; });

    const queue = nodes.filter(n => inDegree[n.id] === 0).map(n => n.id);
    const order: string[] = [];

    while (queue.length > 0) {
      const nodeId = queue.shift()!;
      order.push(nodeId);
      const node = nodes.find(n => n.id === nodeId);
      if (!node) continue;

      // Execute node
      setNodes(p => p.map(n => n.id === nodeId ? { ...n, status: 'running' as NodeStatus } : n));

      try {
        // Collect inputs
        const inputEdges = edges.filter(e => e.toNode === nodeId);
        const nodeInputAttrs = new Set<AttributeType>();
        inputEdges.forEach(e => { if ((e as any).toAttr && (e as any).toAttr !== 'data') nodeInputAttrs.add((e as any).toAttr as AttributeType); });
        let input = '';
        for (const edge of inputEdges) {
          const src = nodes.find(n => n.id === edge.fromNode);
          if (!src) continue;
          const fromAttr = (edge as any).fromAttr;
          if (fromAttr && fromAttr !== 'data' && src.parsedData) {
            const attrValue = src.parsedData[fromAttr as AttributeType];
            if (attrValue) input += `[${ATTRIBUTE_LABELS[fromAttr as AttributeType]}] ${attrValue}\n`;
          } else if (src.parsedData) {
            input += JSON.stringify(src.parsedData) + '\n';
          }
          if (src.attributeContent) input += src.attributeContent + '\n';
          if (src.projectTitle) input += `标题: ${src.projectTitle}\n主题: ${src.projectTheme}\n`;
        }
        if (!input) input = node.attributeContent || runTitle;

        if (node.type === 'reference' && hasContent(node) && !node.parsedData) {
          await parseReference(node);
        } else if (node.type === 'attribute' && nodeInputAttrs.size > 0 && node.attributeContent) {
          await executeAttribute(node, [...nodeInputAttrs][0]);
        } else if (node.type === 'generate') {
          const res = await fetch('/api/story/generate', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: node.generateType || 'chapter_outline', input })
          });
          const data = await res.json();
          if (data.output) setNodes(p => p.map(n => n.id === nodeId ? { ...n, status: 'completed' as NodeStatus, generatedContent: data.output } : n));
        } else if (node.type === 'chapter') {
          const res = await fetch('/api/story/generate', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'chapter', input })
          });
          const data = await res.json();
          if (data.output) {
            const fn = `chapter_${String(node.chapterNumber || 1).padStart(2, '0')}.md`;
            await fetch('/api/story/save-chapter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: data.output, filename: fn, workingDir: 'assets' }) });
            setNodes(p => p.map(n => n.id === nodeId ? { ...n, status: 'draft' as NodeStatus, chapterContent: data.output, localPath: `assets/${fn}` } : n));
          }
        } else {
          setNodes(p => p.map(n => n.id === nodeId ? { ...n, status: 'completed' as NodeStatus } : n));
        }
      } catch (e: any) {
        setNodes(p => p.map(n => n.id === nodeId ? { ...n, status: 'failed' as NodeStatus, error: e.message } : n));
      }

      for (const next of adj[nodeId] || []) { inDegree[next]--; if (inDegree[next] === 0) queue.push(next); }
    }
    setExecuting(false);
  };

  // ─── Auto Layout ─────────────────────────────────────────────────────

  const autoLayout = () => {
    pushHistory();
    const columns: Record<StoryFlowNodeType, StoryFlowNode[]> = { reference: [], parse: [], attribute: [], project: [], generate: [], chapter: [], output: [] };
    nodes.forEach(n => columns[n.type].push(n));

    const colX = [80, 340, 600, 860, 1120, 1380];
    let yStart = 60;

    NODE_TYPE_ORDER.forEach((type, colIdx) => {
      const colNodes = columns[type];
      const colWidth = 200;
      const totalH = colNodes.length * 160;
      const startY = Math.max(yStart, (400 - totalH) / 2);

      colNodes.forEach((node, rowIdx) => {
        setNodes(p => p.map(n => n.id === node.id ? { ...n, x: colX[colIdx], y: startY + rowIdx * 160 } : n));
      });
      if (colNodes.length > 0) yStart = startY + colNodes.length * 160 + 40;
    });
  };

  const resetView = () => { setZoom(1); setPan({ x: 0, y: 0 }); };

  // ─── Helpers ────────────────────────────────────────────────────────

  const getNodePorts = (node: StoryFlowNode) => {
    if (node.type === 'reference' && node.parsedData) return { outputs: ATTRIBUTE_TYPES };
    if (node.type === 'reference') return { outputs: ['data'] };
    if (node.type === 'attribute') return { inputs: ATTRIBUTE_TYPES, outputs: ['data'] };
    if (node.type === 'project') return { inputs: ATTRIBUTE_TYPES, outputs: ['data'] };
    if (node.type === 'generate') return { inputs: ['data'], outputs: ['data'] };
    if (node.type === 'chapter') return { inputs: ['data'], outputs: ['data'] };
    if (node.type === 'output') return { inputs: ['data'] };
    return {};
  };

  const getNodeHeight = (node: StoryFlowNode) => {
    const base = 80;
    if (node.type === 'reference' && node.parsedData) return base + ATTRIBUTE_TYPES.length * 22;
    if (node.type === 'reference') return base;
    if (node.parsedData) return base + ATTRIBUTE_TYPES.length * 24;
    return base;
  };

  const hasContent = (node: StoryFlowNode) => {
    return (node.uploadedFiles?.length || 0) > 0 || (node.files?.length || 0) > 0 || (node.urls?.length || 0) > 0;
  };

  // Get connected attributes for a node
  const getConnectedAttrs = (nodeId: string) => {
    const inputAttrs = new Set<AttributeType>();
    const outputAttrs = new Set<AttributeType>();
    edges.forEach(e => {
      if (e.toNode === nodeId && e.toAttr && e.toAttr !== 'data') inputAttrs.add(e.toAttr as AttributeType);
      if (e.fromNode === nodeId && e.fromAttr && e.fromAttr !== 'data') outputAttrs.add(e.fromAttr as AttributeType);
    });
    return { inputAttrs, outputAttrs };
  };

  const getEdgeColor = (edge: any): string => {
    const attr = edge.fromAttr || edge.toAttr;
    if (attr && attr !== 'data') return ATTRIBUTE_HEX_COLORS[attr as AttributeType] || '#64748b';
    return '#64748b';
  };

  // ─── Render ──────────────────────────────────────────────────────────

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
      <div
        ref={canvasRef}
        className="flex-1 relative overflow-hidden canvas-bg bg-slate-50"
        onClick={() => { setSelectedNode(null); setSelectedEdgeId(null); setConnectingFrom(null); }}
        onMouseDown={handleCanvasMouseDown}
        onWheel={handleWheel}
        style={{ cursor: panning ? 'grabbing' : 'default' }}
      >
        <div className="absolute inset-0 opacity-10" style={{ backgroundImage: 'radial-gradient(circle, #94a3b8 1px, transparent 1px)', backgroundSize: '20px 20px' }} />

        {/* Transform layer */}
        <div className="absolute inset-0" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: '0 0' }}>

          {/* Edges */}
          <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ overflow: 'visible' }}>
            {edges.map(edge => {
              const from = nodes.find(n => n.id === edge.fromNode);
              const to = nodes.find(n => n.id === edge.toNode);
              if (!from || !to) return null;

              // Calculate positions based on node coordinates and attribute type
              const fromAttr = (edge as any).fromAttr;
              const toAttr = (edge as any).toAttr;

              // Helper: calculate Y position for a specific attribute on a node
              const getAttrY = (n: StoryFlowNode, attr: AttributeType | 'data' | undefined): number => {
                if (!attr || attr === 'data') return n.y + getNodeHeight(n) / 2;
                const idx = ATTRIBUTE_TYPES.indexOf(attr);
                if (idx < 0) return n.y + getNodeHeight(n) / 2;

                // Reference node: header(36) + contentTop(8) + summary(16) + attrRow * 24 + halfRow(12)
                if (n.type === 'reference' && n.parsedData) {
                  return n.y + 36 + 8 + 16 + idx * 24 + 12;
                }
                // Attribute node: header(36) + contentTop(8) + attrRow * 24 + halfRow(12)
                if (n.type === 'attribute') {
                  return n.y + 36 + 8 + idx * 24 + 12;
                }
                // Project node: header(36) + contentTop(8) + title(16) + attrRow * 24 + halfRow(12)
                if (n.type === 'project') {
                  return n.y + 36 + 8 + 16 + idx * 24 + 12;
                }
                return n.y + getNodeHeight(n) / 2;
              };

              const fromX = from.x + 192;
              const fromY = getAttrY(from, fromAttr);
              const toX = to.x;
              const toY = getAttrY(to, toAttr);

              const color = getEdgeColor(edge);
              const isSel = selectedEdgeId === edge.id;
              const isHovered = hoveredEdgeId === edge.id;

              return (
                <g key={edge.id}>
                  {/* Invisible wide path for clicking */}
                  <path
                    d={`M ${fromX} ${fromY} C ${(fromX + toX) / 2} ${fromY}, ${(fromX + toX) / 2} ${toY}, ${toX} ${toY}`}
                    stroke="transparent" strokeWidth="14" fill="none"
                    style={{ cursor: 'pointer', pointerEvents: 'stroke' }}
                    onClick={(e) => { e.stopPropagation(); setSelectedEdgeId(isSel ? null : edge.id); }}
                    onMouseEnter={() => setHoveredEdgeId(edge.id)}
                    onMouseLeave={() => setHoveredEdgeId(null)}
                  />
                  {/* Visible curve */}
                  <path
                    d={`M ${fromX} ${fromY} C ${(fromX + toX) / 2} ${fromY}, ${(fromX + toX) / 2} ${toY}, ${toX} ${toY}`}
                    fill="none" stroke={isSel ? "#1e293b" : isHovered ? color : color}
                    strokeWidth={isSel || isHovered ? 3 : 2}
                    opacity={isSel ? 1 : isHovered ? 0.9 : 0.5}
                    style={{ pointerEvents: 'none' }}
                  />
                  {/* Start dot */}
                  <circle cx={fromX} cy={fromY} r={isSel ? 5 : 4} fill={color} opacity={isSel ? 1 : 0.8} style={{ pointerEvents: 'none' }} />
                  {/* End dot */}
                  <circle cx={toX} cy={toY} r={isSel ? 5 : 4} fill={color} opacity={isSel ? 1 : 0.8} style={{ pointerEvents: 'none' }} />
                  {/* Delete button */}
                  {isSel && (
                    <g onClick={(e) => { e.stopPropagation(); pushHistory(); setEdges(p => p.filter(er => er.id !== edge.id)); setSelectedEdgeId(null); }} style={{ cursor: 'pointer', pointerEvents: 'all' }}>
                      <circle cx={(fromX + toX) / 2} cy={(fromY + toY) / 2} r="10" fill="#f43f5e" stroke="white" strokeWidth="1.5" />
                      <text x={(fromX + toX) / 2} y={(fromY + toY) / 2 + 4} textAnchor="middle" fill="white" fontSize="13" fontWeight="bold" style={{ pointerEvents: 'none' }}>×</text>
                    </g>
                  )}
                </g>
              );
            })}
            {connectingFrom && (() => {
              const from = nodes.find(n => n.id === connectingFrom.nodeId);
              if (!from) return null;
              const fromX = from.x + 192;
              const fromY = from.y + getNodeHeight(from) / 2;
              return <path d={`M ${fromX} ${fromY} C ${(fromX + mousePos.x) / 2} ${fromY}, ${(fromX + mousePos.x) / 2} ${mousePos.y}, ${mousePos.x} ${mousePos.y}`} fill="none" stroke="#f43f5e" strokeWidth="2" strokeDasharray="4,4" style={{ pointerEvents: 'none' }} />;
            })()}
          </svg>

          {/* Nodes */}
          {nodes.map(node => {
            const isSelected = selectedNode === node.id;
            const isEditing = editingNode?.id === node.id;
            const hasParsedData = !!node.parsedData;
            const { inputAttrs, outputAttrs } = getConnectedAttrs(node.id);

            return (
              <div key={node.id} data-node={node.id}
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
                    {node.type === 'reference' ? ' 参考资料' : node.type === 'attribute' ? '📋 中间值' : node.type === 'project' ? '📖 小说项目' : node.type === 'generate' ? ' 生成' : node.type === 'chapter' ? '📝 章节' : '📄 输出'}
                  </span>
                  <button onClick={(e) => { e.stopPropagation(); removeNode(node.id); }} className="text-slate-400 hover:text-rose-500 cursor-pointer"><XCircle className="w-3.5 h-3.5" /></button>
                </div>

                {/* Content */}
                <div className="px-3 py-2">
                  {node.type === 'reference' && (
                    <div className="space-y-1">
                      <div className="text-[9px] text-slate-400">
                        {(node.uploadedFiles?.length || 0) > 0 ? `${node.uploadedFiles!.length} 个文件` : `${node.files?.length || 0} 段内容, ${node.urls?.length || 0} 个链接`}
                      </div>
                      {node.status === 'running' && node.parsingProgress && (
                        <div className="text-[9px] text-blue-600 font-bold">
                          解析中 {node.parsingProgress.current + 1}/{node.parsingProgress.total} {node.parsingProgress.attr ? ATTRIBUTE_LABELS[node.parsingProgress.attr] : ''}
                        </div>
                      )}
                      {hasParsedData && node.parsedData && (
                        <div className="space-y-0.5 mt-1">
                          {ATTRIBUTE_TYPES.map(attr => {
                            const isConnected = outputAttrs.has(attr);
                            const hasFailed = ((node.parsedData as any)._failedAttrs || []).includes(attr);
                            return (
                              <div key={attr} className="flex items-start gap-1.5 justify-between">
                                <div className="flex items-start gap-1.5 flex-1 min-w-0">
                                  <span className={`text-[8px] px-1 py-0.5 rounded font-bold shrink-0 flex items-center gap-0.5 ${ATTRIBUTE_COLORS[attr]} ${isConnected ? 'ring-1 ring-offset-1 ring-current' : ''}`}>
                                    {isConnected && <span className="inline-block w-1.5 h-1.5 rounded-full bg-current opacity-60" />}
                                    {ATTRIBUTE_LABELS[attr]}
                                  </span>
                                  <span className="text-[8px] text-slate-600 truncate">
                                    {node.parsedData![attr] ? (node.parsedData[attr].length > 60 ? node.parsedData[attr].slice(0, 60) + '…' : node.parsedData[attr]) : '—'}
                                  </span>
                                </div>
                                <button
                                  ref={el => { if (el) portRefs.current.set(`out-${node.id}-${attr}`, el); else portRefs.current.delete(`out-${node.id}-${attr}`); }}
                                  className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 hover:scale-125 transition-transform cursor-crosshair ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').split(' ')[1].replace('700', '400')}`}
                                  title={`连接: ${ATTRIBUTE_LABELS[attr]}`}
                                  onClick={(e) => { e.stopPropagation(); startConnect(node.id, attr); }}
                                />
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {node.error && (
                        <div className="text-[9px] text-rose-600">
                          {node.error}
                          {node.parsedData && (node.parsedData as any)._failedAttrs?.length > 0 && (
                            <span className="ml-1 text-rose-500 cursor-pointer hover:underline" onClick={() => {
                              const failed = (node.parsedData as any)._failedAttrs;
                              failed.forEach((attr: AttributeType) => retryAttribute(node, attr));
                            }}>点击重试</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {node.type === 'attribute' && (
                    <div className="space-y-2">
                      {/* Input attribute selector */}
                      {inputAttrs.size > 0 ? (
                        <div className="space-y-1">
                          <div className="text-[8px] text-slate-400 font-bold uppercase">输入</div>
                          {ATTRIBUTE_TYPES.filter(a => inputAttrs.has(a)).map(attr => (
                            <div key={attr} className="flex items-center gap-1.5">
                              <button
                                ref={el => { if (el) portRefs.current.set(`in-${node.id}-${attr}`, el); else portRefs.current.delete(`in-${node.id}-${attr}`); }}
                                className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ring-2 ring-offset-1 ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').split(' ')[1].replace('700', '400')}`}
                                onClick={(e) => { e.stopPropagation(); completeConnect(node.id, attr); }}
                              />
                              <span className={`text-[9px] px-1.5 py-0.5 rounded ${ATTRIBUTE_COLORS[attr]}`}>{ATTRIBUTE_LABELS[attr]}</span>
                              <span className="text-[8px] text-slate-400">← 已连接</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div>
                          <div className="text-[8px] text-slate-400 font-bold uppercase mb-1">选择输入属性</div>
                          <div className="grid grid-cols-2 gap-1">
                            {ATTRIBUTE_TYPES.map(attr => (
                              <button
                                key={attr}
                                ref={el => { if (el) portRefs.current.set(`in-${node.id}-${attr}`, el); else portRefs.current.delete(`in-${node.id}-${attr}`); }}
                                className={`text-[9px] px-2 py-1 rounded border-2 border-dashed hover:border-solid cursor-crosshair transition-all ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').replace('700', '300').replace('100', '50')} hover:scale-105`}
                                onClick={(e) => { e.stopPropagation(); completeConnect(node.id, attr); }}
                              >
                                {ATTRIBUTE_LABELS[attr]}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* User input */}
                      <div>
                        <label className="text-[8px] text-slate-400 font-bold uppercase">补充输入</label>
                        <textarea
                          value={node.attributeContent || ''}
                          onChange={(e) => { e.stopPropagation(); setNodes(p => p.map(n => n.id === node.id ? { ...n, attributeContent: e.target.value } : n)); }}
                          onMouseDown={(e) => e.stopPropagation()}
                          placeholder="输入补充要求..."
                          rows={3}
                          className="w-full bg-slate-50 border border-slate-200 text-[10px] text-slate-700 p-1.5 rounded mt-0.5 resize-none focus:outline-none focus:border-purple-400"
                        />
                      </div>

                      {/* Execute button */}
                      <button
                        onClick={(e) => { e.stopPropagation(); if (inputAttrs.size > 0) executeAttribute(node, [...inputAttrs][0]); }}
                        disabled={executing || inputAttrs.size === 0}
                        title={inputAttrs.size === 0 ? '请先连接上游属性' : ''}
                        className="w-full flex items-center justify-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-all cursor-pointer disabled:opacity-40"
                      >
                        {executing && node.status === 'running' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />} 生成
                      </button>

                      {/* Error display */}
                      {node.error && node.status === 'failed' && (
                        <div className="text-[9px] text-rose-600 bg-rose-50 border border-rose-200 rounded px-2 py-1">{node.error}</div>
                      )}

                      {/* Generated result */}
                      {node.attributeContent && node.status === 'completed' && node.attributeType && (
                        <div>
                          <div className="text-[8px] text-slate-400 font-bold uppercase mb-0.5">
                            {ATTRIBUTE_LABELS[node.attributeType]} · 生成结果
                          </div>
                          <div className="bg-indigo-50 border border-indigo-200 rounded p-1.5 text-[10px] text-slate-700 max-h-[80px] overflow-y-auto whitespace-pre-wrap">
                            {node.attributeContent}
                          </div>
                        </div>
                      )}

                      {/* Output port */}
                      <button
                        ref={el => { if (el) portRefs.current.set(`out-${node.id}-data`, el); else portRefs.current.delete(`out-${node.id}-data`); }}
                        className="w-3 h-3 rounded-full border-2 border-blue-400 hover:bg-blue-100 cursor-crosshair float-right"
                        onClick={(e) => { e.stopPropagation(); startConnect(node.id, 'data'); }}
                      />
                    </div>
                  )}

                  {node.type === 'project' && (
                    <div className="space-y-2">
                      {/* Title */}
                      <div className="text-[10px] font-bold text-slate-700">{node.projectTitle}</div>

                      {/* Connected attributes */}
                      <div className="space-y-0.5">
                        {ATTRIBUTE_TYPES.filter(a => inputAttrs.has(a)).length > 0 && (
                          <div className="text-[8px] text-slate-400 font-bold uppercase">输入属性</div>
                        )}
                        {ATTRIBUTE_TYPES.filter(a => inputAttrs.has(a)).map(attr => (
                          <div key={attr} className="flex items-center gap-1.5">
                            <button
                              ref={el => { if (el) portRefs.current.set(`in-${node.id}-${attr}`, el); else portRefs.current.delete(`in-${node.id}-${attr}`); }}
                              className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ring-2 ring-offset-1 ${ATTRIBUTE_COLORS[attr].replace('text-', 'border-').split(' ')[1].replace('700', '400')}`}
                              onClick={(e) => { e.stopPropagation(); completeConnect(node.id, attr); }}
                            />
                            <span className={`text-[9px] px-1.5 py-0.5 rounded ${ATTRIBUTE_COLORS[attr]}`}>{ATTRIBUTE_LABELS[attr]}</span>
                          </div>
                        ))}
                      </div>

                      {/* Chapter config */}
                      <div>
                        <label className="text-[8px] text-slate-400 font-bold uppercase">章节数</label>
                        <input type="number" value={node.chapterNumber || 10} min={1} max={100}
                          onChange={(e) => setNodes(p => p.map(n => n.id === node.id ? { ...n, chapterNumber: parseInt(e.target.value) || 1 } : n))}
                          className="w-full bg-slate-50 border border-slate-200 text-[10px] px-2 py-1 rounded mt-0.5 focus:outline-none focus:border-purple-400" />
                      </div>

                      {/* Word count config */}
                      <div>
                        <label className="text-[8px] text-slate-400 font-bold uppercase">每章字数</label>
                        <input type="number" value={node.projectTheme ? parseInt(node.projectTheme) || 2000 : 2000} min={500} max={10000} step={500}
                          onChange={(e) => setNodes(p => p.map(n => n.id === node.id ? { ...n, projectTheme: e.target.value } : n))}
                          className="w-full bg-slate-50 border border-slate-200 text-[10px] px-2 py-1 rounded mt-0.5 focus:outline-none focus:border-purple-400" />
                      </div>

                      {/* Preview button */}
                      <button onClick={(e) => { e.stopPropagation(); setEditingNode(node); }}
                        className="w-full flex items-center justify-center gap-1 bg-slate-600 hover:bg-slate-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-all cursor-pointer">
                        预览/编辑
                      </button>

                      {/* Generate button */}
                      <button onClick={(e) => { e.stopPropagation(); executeProject(node); }}
                        disabled={executing || inputAttrs.size === 0}
                        className="w-full flex items-center justify-center gap-1 bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-all cursor-pointer disabled:opacity-40">
                        {executing && node.status === 'running' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />} 开始生成
                      </button>

                      {/* Outline preview */}
                      {node.generatedContent && (
                        <div>
                          <div className="text-[8px] text-slate-400 font-bold uppercase mb-0.5">大纲预览</div>
                          <div className="bg-emerald-50 border border-emerald-200 rounded p-1.5 text-[9px] text-slate-600 max-h-[100px] overflow-y-auto whitespace-pre-wrap">
                            {node.generatedContent}
                          </div>
                        </div>
                      )}

                      {/* Output port */}
                      <button
                        ref={el => { if (el) portRefs.current.set(`out-${node.id}-data`, el); else portRefs.current.delete(`out-${node.id}-data`); }}
                        className="w-3 h-3 rounded-full border-2 border-rose-400 hover:bg-rose-100 cursor-crosshair float-right"
                        onClick={(e) => { e.stopPropagation(); startConnect(node.id, 'data'); }}
                      />
                    </div>
                  )}

                  {node.type === 'generate' && (
                    <div className="space-y-1">
                      {/* Input port */}
                      <div className="flex items-center gap-1.5">
                        <button
                          ref={el => { if (el) portRefs.current.set(`in-${node.id}-data`, el); else portRefs.current.delete(`in-${node.id}-data`); }}
                          className="w-3.5 h-3.5 rounded-full border-2 border-slate-300 hover:border-emerald-500 shrink-0 cursor-crosshair"
                          onClick={(e) => { e.stopPropagation(); completeConnect(node.id, 'data'); }}
                        />
                        <span className="text-[9px] text-slate-500">← 连接上游</span>
                      </div>
                      {node.generatedContent && (
                        <div className="bg-slate-50 border border-slate-200 rounded p-1 text-[10px] text-slate-600 max-h-[60px] overflow-y-auto whitespace-pre-wrap">{node.generatedContent.slice(0, 200)}...</div>
                      )}
                      {/* Output port */}
                      <button
                        ref={el => { if (el) portRefs.current.set(`out-${node.id}-data`, el); else portRefs.current.delete(`out-${node.id}-data`); }}
                        className="w-3 h-3 rounded-full border-2 border-amber-400 hover:bg-amber-100 cursor-crosshair float-right"
                        onClick={(e) => { e.stopPropagation(); startConnect(node.id, 'data'); }}
                      />
                    </div>
                  )}

                  {node.type === 'chapter' && (
                    <div className="space-y-1">
                      {/* Input port */}
                      <div className="flex items-center gap-1.5">
                        <button
                          ref={el => { if (el) portRefs.current.set(`in-${node.id}-data`, el); else portRefs.current.delete(`in-${node.id}-data`); }}
                          className="w-3.5 h-3.5 rounded-full border-2 border-slate-300 hover:border-emerald-500 shrink-0 cursor-crosshair"
                          onClick={(e) => { e.stopPropagation(); completeConnect(node.id, 'data'); }}
                        />
                        <span className="text-[9px] text-slate-500">← 连接上游</span>
                      </div>
                      {node.chapterContent && (
                        <div className="bg-slate-50 border border-slate-200 rounded p-1 text-[10px] text-slate-600 max-h-[60px] overflow-y-auto whitespace-pre-wrap">{node.chapterContent.slice(0, 200)}...</div>
                      )}
                      {/* Output port */}
                      <button
                        ref={el => { if (el) portRefs.current.set(`out-${node.id}-data`, el); else portRefs.current.delete(`out-${node.id}-data`); }}
                        className="w-3 h-3 rounded-full border-2 border-emerald-400 hover:bg-emerald-100 cursor-crosshair float-right"
                        onClick={(e) => { e.stopPropagation(); startConnect(node.id, 'data'); }}
                      />
                    </div>
                  )}

                  {node.type === 'output' && (
                    <div className="space-y-2">
                      {/* Input port */}
                      <div className="flex items-center gap-1.5">
                        <button
                          ref={el => { if (el) portRefs.current.set(`in-${node.id}-data`, el); else portRefs.current.delete(`in-${node.id}-data`); }}
                          className="w-3.5 h-3.5 rounded-full border-2 border-slate-300 hover:border-emerald-500 shrink-0 cursor-crosshair"
                          onClick={(e) => { e.stopPropagation(); completeConnect(node.id, 'data'); }}
                        />
                        <span className="text-[9px] text-slate-500">← 连接上游</span>
                      </div>

                      {/* Output path config */}
                      <WorkingDirInput
                        value={node.localPath || ''}
                        onChange={(path) => setNodes(p => p.map(n => n.id === node.id ? { ...n, localPath: path } : n))}
                        accent="indigo"
                        label="输出路径"
                        placeholder="选择或输入输出目录"
                      />

                      {/* Export button */}
                      <button onClick={(e) => { e.stopPropagation(); exportNovel(node); }}
                        disabled={!node.localPath}
                        className="w-full flex items-center justify-center gap-1 bg-green-600 hover:bg-green-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-all cursor-pointer disabled:opacity-40">
                        <Save className="w-3 h-3" /> 导出文档
                      </button>

                      {/* Export status */}
                      {node.status === 'completed' && <div className="text-[9px] text-emerald-600">✅ 已导出</div>}
                      {node.error && <div className="text-[9px] text-rose-600">{node.error}</div>}
                    </div>
                  )}
                </div>

                {/* Footer */}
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
              </div>
            );
          })}
        </div>

        {/* Empty state */}
        {nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center"><div className="text-center space-y-3"><div className="text-4xl">📚</div><p className="text-sm font-bold text-slate-500">添加参考资料节点开始创作</p></div></div>
        )}
      </div>

      {/* Editor Panel */}
      {editingNode && (
        <div className="w-80 bg-white border-l border-slate-200 p-4 space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800">{editingNode.type === 'reference' ? ' 参考资料' : editingNode.type === 'project' ? '📖 项目' : editingNode.type === 'attribute' ? '📋 中间值' : editingNode.type === 'chapter' ? '📝 章节' : editingNode.type === 'output' ? '📄 输出' : '编辑'}</h3>
            <button onClick={() => setEditingNode(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><XCircle className="w-4 h-4" /></button>
          </div>

          {editingNode.type === 'reference' && (
            <div className="space-y-3">
              <div>
                <label className="text-[10px] text-slate-500 font-bold uppercase">上传文件</label>
                <input ref={fileInputRef} type="file" multiple accept=".txt,.md,.pdf,.doc,.docx" className="hidden"
                  onChange={(e) => { if (e.target.files) handleFileUpload(editingNode.id, e.target.files); e.target.value = ''; }} />
                <div className="mt-1 border-2 border-dashed border-slate-200 hover:border-purple-400 rounded-lg p-4 text-center cursor-pointer transition-colors"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files) handleFileUpload(editingNode.id, e.dataTransfer.files); }}>
                  <Upload className="w-4 h-4 mx-auto mb-1 text-slate-400" />
                  <div className="text-[10px] text-slate-500">点击或拖拽上传</div>
                  <div className="text-[9px] text-slate-400">TXT / MD / PDF / DOC / DOCX</div>
                </div>
                {uploadingFile && <div className="flex items-center gap-1 mt-1 text-[10px] text-blue-600"><Loader2 className="w-3 h-3 animate-spin" /> 上传中...</div>}
              </div>
              {editingNode.uploadedFiles && editingNode.uploadedFiles.length > 0 && (
                <div><label className="text-[10px] text-slate-500 font-bold uppercase">已上传文件 ({editingNode.uploadedFiles.length})</label>
                  <div className="space-y-1 mt-1">
                    {editingNode.uploadedFiles.map(f => (
                      <div key={f.id} className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1"><FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" /><span className="text-[10px] text-slate-700 truncate">{f.name}</span><span className="text-[9px] text-slate-400 shrink-0">{formatFileSize(f.size)}</span></div>
                        <button onClick={() => removeUploadedFile(editingNode.id, f.id)} className="text-slate-400 hover:text-rose-500 cursor-pointer ml-1 shrink-0"><Trash2 className="w-3 h-3" /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <label className="text-[10px] text-slate-500 font-bold uppercase">粘贴文本</label>
                <textarea value={textInput} onChange={(e) => setTextInput(e.target.value)} placeholder="粘贴小说内容..." rows={4} className="w-full bg-slate-50 border border-slate-200 text-xs text-slate-700 p-2 rounded-lg focus:outline-none focus:border-purple-400 resize-none mt-1" />
                <button onClick={() => { if (!textInput) return; pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, files: [...(n.files || []), textInput] } : n)); setTextInput(''); }}
                  className="mt-1 w-full flex items-center justify-center gap-1 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer"><Upload className="w-3.5 h-3.5" /> 添加</button>
              </div>
              <div>
                <label className="text-[10px] text-slate-500 font-bold uppercase">URL 抓取</label>
                <div className="flex gap-1.5 mt-1">
                  <input type="url" placeholder="https://..." value={urlInput} onChange={(e) => setUrlInput(e.target.value)} className="flex-1 bg-slate-50 border border-slate-200 text-xs px-2 py-1.5 rounded-lg focus:outline-none focus:border-purple-400" />
                  <button onClick={async () => { if (!urlInput) return; setFetchingUrl(true); try { const r = await fetch('/api/story/fetch-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: urlInput }) }); const d = await r.json(); if (d.content) { pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, urls: [...(n.urls || []), urlInput], files: [...(n.files || []), d.content] } : n)); } } catch {} setFetchingUrl(false); }} disabled={fetchingUrl} className="px-2 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg cursor-pointer disabled:opacity-40">抓取</button>
                </div>
              </div>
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
                            <span className={`text-[9px] flex-1 ${isExpanded ? '' : 'truncate'}`}>{isExpanded ? value : summary}</span>
                          </div>
                          {isExpanded && (
                            <div className="mt-1 space-y-1">
                              <textarea value={value} onChange={(e) => { const newVal = e.target.value; setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, parsedData: { ...n.parsedData!, [attr]: newVal } } : n)); }} rows={6} className="w-full bg-slate-50 border border-slate-200 rounded p-2 text-[10px] whitespace-pre-wrap resize-y focus:outline-none focus:border-purple-400" />
                              <button onClick={async () => {
                                const content = `${(editingNode.uploadedFiles || []).map(f => f.textContent).join('\n\n')}\n\n${(editingNode.files || []).join('\n\n')}`.trim();
                                if (!content) return;
                                const res = await fetch('/api/story/parse-attribute', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ textContent: content.slice(0, 20000), attribute: attr }) });
                                const data = await res.json();
                                if (data.content) setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, parsedData: { ...n.parsedData!, [attr]: data.content } } : n));
                              }} className="text-[9px] text-purple-600 hover:text-purple-700 font-bold cursor-pointer">重新解析</button>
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

          {editingNode.type === 'project' && (
            <div className="space-y-3">
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">标题</label>
                <input value={editingNode.projectTitle || ''} onChange={(e) => { pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, projectTitle: e.target.value } : n)); setEditingNode(prev => prev ? { ...prev, projectTitle: e.target.value } : null); }} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1" />
              </div>
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">主题</label>
                <textarea value={editingNode.projectTheme || ''} onChange={(e) => { pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, projectTheme: e.target.value } : n)); setEditingNode(prev => prev ? { ...prev, projectTheme: e.target.value } : null); }} placeholder="描述..." rows={3} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1 resize-none" />
              </div>
            </div>
          )}

          {editingNode.type === 'attribute' && (
            <div className="space-y-3">
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">补充输入</label>
                <textarea value={editingNode.attributeContent || ''} onChange={(e) => { pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, attributeContent: e.target.value } : n)); setEditingNode(prev => prev ? { ...prev, attributeContent: e.target.value } : null); }} placeholder="输入补充要求..." rows={6} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1 resize-y" />
              </div>
              {editingNode.attributeContent && editingNode.status === 'completed' && editingNode.attributeType && (
                <div><label className="text-[10px] text-slate-500 font-bold uppercase">生成结果</label>
                  <div className="bg-indigo-50 border border-indigo-200 p-2 rounded mt-1 max-h-[200px] overflow-y-auto"><pre className="text-[10px] whitespace-pre-wrap">{editingNode.attributeContent}</pre></div>
                </div>
              )}
              <button onClick={() => executeAttribute(editingNode, editingNode.attributeType || 'style')} disabled={executing} className="w-full flex items-center justify-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-3 py-2 rounded-lg cursor-pointer disabled:opacity-40">
                {executing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />} 生成
              </button>
            </div>
          )}

          {editingNode.type === 'chapter' && (
            <div className="space-y-3">
              <div><label className="text-[10px] text-slate-500 font-bold uppercase">章节号</label>
                <input type="number" value={editingNode.chapterNumber || 1} onChange={(e) => { pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, chapterNumber: parseInt(e.target.value) } : n)); setEditingNode(prev => prev ? { ...prev, chapterNumber: parseInt(e.target.value) } : null); }} className="w-full bg-slate-50 border border-slate-200 text-xs p-2 rounded-lg mt-1" />
              </div>
              {editingNode.chapterContent && (
                <div><label className="text-[10px] text-slate-500 font-bold uppercase">内容</label>
                  <div className="bg-slate-50 border border-slate-200 p-2 rounded mt-1 max-h-[200px] overflow-y-auto"><pre className="text-[10px] whitespace-pre-wrap">{editingNode.chapterContent}</pre></div>
                </div>
              )}
            </div>
          )}

          {editingNode.type === 'output' && (
            <div className="space-y-3">
              <WorkingDirInput
                value={editingNode.localPath || ''}
                onChange={(path) => { pushHistory(); setNodes(p => p.map(n => n.id === editingNode.id ? { ...n, localPath: path } : n)); setEditingNode(prev => prev ? { ...prev, localPath: path } : null); }}
                accent="indigo"
                label="输出路径"
                placeholder="选择或输入输出目录"
              />
              {editingNode.generatedContent && (
                <div><label className="text-[10px] text-slate-500 font-bold uppercase">大纲预览</label>
                  <div className="bg-slate-50 border border-slate-200 p-2 rounded mt-1 max-h-[200px] overflow-y-auto"><pre className="text-[10px] whitespace-pre-wrap">{editingNode.generatedContent}</pre></div>
                </div>
              )}
            </div>
          )}

          {(editingNode.type === 'generate' || editingNode.type === 'chapter') && (
            <button onClick={() => executeNode(editingNode)} disabled={executing} className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-2 rounded-lg cursor-pointer disabled:opacity-40">
              {executing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} 执行
            </button>
          )}
        </div>
      )}

      {/* Toolbar */}
      <div className="absolute top-3 right-3 flex items-center gap-2 z-20 flex-wrap max-w-xs">
        <button onClick={executeAll} disabled={executing || nodes.length === 0} className="flex items-center gap-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"><Play className="w-3.5 h-3.5" /> 执行全部</button>
        <button onClick={autoLayout} className="flex items-center gap-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer hover:bg-slate-50"><LayoutGrid className="w-3.5 h-3.5" /></button>
        <button onClick={() => setZoom(z => Math.min(2, z * 1.2))} className="flex items-center gap-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer hover:bg-slate-50"><ZoomIn className="w-3.5 h-3.5" /></button>
        <button onClick={() => setZoom(z => Math.max(0.3, z / 1.2))} className="flex items-center gap-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer hover:bg-slate-50"><ZoomOut className="w-3.5 h-3.5" /></button>
        <button onClick={resetView} className="flex items-center gap-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer hover:bg-slate-50"><Maximize2 className="w-3.5 h-3.5" /></button>
        <button onClick={undo} disabled={historyIndex <= 0} className="flex items-center gap-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"><Undo2 className="w-3.5 h-3.5" /></button>
        <button onClick={redo} disabled={historyIndex >= history.length - 1} className="flex items-center gap-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-2 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"><Redo2 className="w-3.5 h-3.5" /></button>
        <button onClick={saveWorkflow} disabled={saving} className="flex items-center gap-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"><Save className="w-3.5 h-3.5" /> {saving ? '保存中...' : '保存'}</button>
        {zoom !== 1 && <span className="text-[10px] text-slate-500 font-mono">{Math.round(zoom * 100)}%</span>}
      </div>
    </div>
  );
}
