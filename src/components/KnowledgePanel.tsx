/**
 * Knowledge Base Panel — main entry point with tabs for browsing, viewing, chatting, and collecting.
 */
import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Library, FileText, MessageSquare, Download, FolderTree, Settings, Search,
  Plus, RefreshCw, Eye, Trash2, Tag, Link, BookMarked, Globe, FilePlus
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { confirmDialog, showToast } from './feedback';
import remarkGfm from 'remark-gfm';
import DocViewer from './DocViewer';
import RagChatPanel from './RagChatPanel';

interface KnowledgeDoc {
  id: string;
  title: string;
  path: string;
  category: string | null;
  content: string;
  summary: string | null;
  wordCount: number;
  source: string;
  sourceUrl: string | null;
  tags: string[];
  annotations: any[];
  relatedDocIds: string[];
  status: string;
  hasEmbedding: number;
  createdAt: string;
  updatedAt: string;
}

interface CategoryNode {
  id: string;
  name: string;
  parentPath: string | null;
  description: string;
  children: CategoryNode[];
  docCount: number;
}

export default function KnowledgePanel() {
  const [activeTab, setActiveTab] = useState<'browse' | 'view' | 'chat' | 'collect' | 'settings'>('browse');
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDoc | null>(null);
  const [categories, setCategories] = useState<CategoryNode[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newDoc, setNewDoc] = useState({ title: '', content: '', category: '', tags: '' });

  useEffect(() => { fetchDocs(); fetchCategories(); fetchStats(); }, []);

  const fetchDocs = async () => {
    try {
      const res = await fetch('/api/knowledge/docs');
      if (res.ok) {
        const data = await res.json();
        setDocs(data.docs || []);
      }
    } catch (e) { console.error('Failed to fetch docs', e); }
  };

  const fetchCategories = async () => {
    try {
      const res = await fetch('/api/knowledge/categories');
      if (res.ok) {
        const data = await res.json();
        setCategories(data.tree || []);
      }
    } catch (e) { console.error('Failed to fetch categories', e); }
  };

  const fetchStats = async () => {
    try {
      const res = await fetch('/api/knowledge/stats');
      if (res.ok) setStats(await res.json());
    } catch (e) { /* ignore */ }
  };

  const handleSelectDoc = async (doc: KnowledgeDoc) => {
    setSelectedDoc(doc);
    setActiveTab('view');
    // Fetch full content if not already loaded
    if (!doc.content) {
      try {
        const res = await fetch(`/api/knowledge/docs/${doc.id}`);
        if (res.ok) {
          const data = await res.json();
          setSelectedDoc(data.doc);
        }
      } catch (e) { /* ignore */ }
    }
  };

  const handleCreateDoc = async () => {
    if (!newDoc.title || !newDoc.content) return;
    setLoading(true);
    try {
      const res = await fetch('/api/knowledge/docs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newDoc.title,
          content: newDoc.content,
          category: newDoc.category || null,
          tags: newDoc.tags.split(',').map(t => t.trim()).filter(Boolean),
        }),
      });
      if (res.ok) {
        setNewDoc({ title: '', content: '', category: '', tags: '' });
        setShowCreate(false);
        await fetchDocs();
        await fetchStats();
      }
    } catch (e) { console.error('Failed to create doc', e); }
    setLoading(false);
  };

  const handleDeleteDoc = async (id: string) => {
    if (!(await confirmDialog({ title: '确定删除此文档？', message: '文档及其向量索引将被移除，此操作不可恢复。', confirmText: '删除', danger: true }))) return;
    try {
      const res = await fetch(`/api/knowledge/docs/${id}`, { method: 'DELETE' });
      if (res.ok) {
        showToast('已删除文档', 'success');
      } else {
        showToast(`删除失败（HTTP ${res.status}）`, 'error');
      }
      if (selectedDoc?.id === id) setSelectedDoc(null);
      await fetchDocs();
      await fetchStats();
    } catch (e: any) {
      showToast(`删除失败：${e?.message || e}`, 'error');
    }
  };

  const filteredDocs = docs.filter(d =>
    d.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (d.tags || []).some(t => t.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const sourceIcon = (source: string) => {
    if (source === 'url') return <Globe className="w-3 h-3 text-blue-500" />;
    if (source === 'file') return <FilePlus className="w-3 h-3 text-green-500" />;
    return <FileText className="w-3 h-3 text-slate-500" />;
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-teal-100 rounded-lg flex items-center justify-center">
              <Library className="w-4 h-4 text-teal-600" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">本地知识库</h2>
              <p className="text-xs text-slate-500">
                {stats ? `${stats.totalDocs} 文档 · ${stats.embeddedChunks} 向量块 · ${stats.totalCategories} 分类` : '加载中...'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => { fetchDocs(); fetchCategories(); fetchStats(); }}
              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
            </button>
            <button
              onClick={() => setShowCreate(true)}
              className="px-3 py-1.5 text-xs font-medium bg-teal-600 text-white rounded-lg hover:bg-teal-700 cursor-pointer flex items-center gap-1"
            >
              <Plus className="w-3 h-3" /> 新建文档
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 bg-white rounded-lg border border-slate-200 w-fit">
        {([
          { key: 'browse', icon: FolderTree, label: '浏览' },
          { key: 'view', icon: Eye, label: '阅读' },
          { key: 'chat', icon: MessageSquare, label: 'AI 对话' },
          { key: 'collect', icon: Download, label: '采集' },
          { key: 'settings', icon: Settings, label: '设置' },
        ] as const).map(tab => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all cursor-pointer flex items-center gap-1.5 ${
              activeTab === tab.key
                ? 'text-white bg-teal-600 shadow-sm'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <tab.icon className="w-3.5 h-3.5" />
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Create Document Modal */}
      {showCreate && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-lg mx-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-slate-900 mb-4">新建文档</h3>
            <div className="space-y-3">
              <input
                type="text"
                placeholder="标题"
                value={newDoc.title}
                onChange={e => setNewDoc(d => ({ ...d, title: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              <input
                type="text"
                placeholder="分类（如 tech/ai）"
                value={newDoc.category}
                onChange={e => setNewDoc(d => ({ ...d, category: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              <input
                type="text"
                placeholder="标签（逗号分隔）"
                value={newDoc.tags}
                onChange={e => setNewDoc(d => ({ ...d, tags: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              <textarea
                placeholder="文档内容（Markdown）"
                value={newDoc.content}
                onChange={e => setNewDoc(d => ({ ...d, content: e.target.value }))}
                rows={6}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button onClick={handleCreateDoc} disabled={loading || !newDoc.title || !newDoc.content} className="px-3 py-1.5 text-xs bg-teal-600 text-white rounded-lg cursor-pointer disabled:opacity-50">
                {loading ? '创建中...' : '创建'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      <AnimatePresence mode="wait">
        <motion.div key={activeTab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.15 }}>

          {/* Browse Tab */}
          {activeTab === 'browse' && (
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
              {/* Category Sidebar */}
              <div className="lg:col-span-1 bg-white rounded-xl border border-slate-200 p-4">
                <h3 className="text-xs font-semibold text-slate-700 mb-3 flex items-center gap-1.5">
                  <FolderTree className="w-3.5 h-3.5" /> 分类
                </h3>
                {categories.length === 0 ? (
                  <p className="text-xs text-slate-400">暂无分类</p>
                ) : (
                  <CategoryTree nodes={categories} onSelect={(name) => setSearchQuery(name)} />
                )}
              </div>

              {/* Doc List */}
              <div className="lg:col-span-3 bg-white rounded-xl border border-slate-200 p-4">
                <div className="flex items-center gap-2 mb-3">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="搜索文档标题或标签..."
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                </div>

                {filteredDocs.length === 0 ? (
                  <div className="text-center py-12">
                    <Library className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm text-slate-500">暂无文档</p>
                    <p className="text-xs text-slate-400 mt-1 mb-3">手动创建，或切换到「采集」从网页/文件添加</p>
                    <button
                      onClick={() => setShowCreate(true)}
                      className="px-3 py-1.5 text-xs font-medium bg-teal-600 text-white rounded-lg hover:bg-teal-700 cursor-pointer inline-flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" /> 新建文档
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-96 overflow-y-auto">
                    {filteredDocs.map(doc => (
                      <div
                        key={doc.id}
                        className="p-3 rounded-lg border border-slate-100 hover:border-teal-200 hover:bg-teal-50/50 transition-all group"
                      >
                        <div className="flex items-start justify-between">
                          <div className="flex-1 min-w-0 cursor-pointer" onClick={() => handleSelectDoc(doc)}>
                            <div className="flex items-center gap-1.5">
                              {sourceIcon(doc.source)}
                              <h4 className="text-sm font-medium text-slate-800 truncate">{doc.title}</h4>
                            </div>
                            {doc.summary && (
                              <p className="text-xs text-slate-500 mt-1 line-clamp-2">{doc.summary}</p>
                            )}
                            <div className="flex items-center gap-2 mt-1.5">
                              {doc.tags?.map((t, i) => (
                                <span key={i} className="text-[10px] px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded">{t}</span>
                              ))}
                              <span className="text-[10px] text-slate-400">
                                {doc.wordCount} 字 · {new Date(doc.updatedAt).toLocaleDateString('zh-CN')}
                              </span>
                              {doc.hasEmbedding ? (
                                <span className="text-[10px] px-1.5 py-0.5 bg-green-100 text-green-700 rounded">已索引</span>
                              ) : (
                                <span className="text-[10px] px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded">未索引</span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              onClick={() => handleSelectDoc(doc)}
                              className="p-1 rounded hover:bg-slate-200 cursor-pointer"
                              title="查看"
                            >
                              <Eye className="w-3 h-3 text-slate-500" />
                            </button>
                            <button
                              onClick={() => handleDeleteDoc(doc.id)}
                              className="p-1 rounded hover:bg-red-100 cursor-pointer"
                              title="删除"
                            >
                              <Trash2 className="w-3 h-3 text-red-500" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* View Tab */}
          {activeTab === 'view' && (
            <DocViewer doc={selectedDoc} onBack={() => setActiveTab('browse')} />
          )}

          {/* Chat Tab */}
          {activeTab === 'chat' && (
            <RagChatPanel />
          )}

          {/* Collect Tab */}
          {activeTab === 'collect' && <CollectorTab onRefresh={fetchDocs} />}

          {/* Settings Tab */}
          {activeTab === 'settings' && <SettingsTab />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function CategoryTree({ nodes, onSelect }: { nodes: CategoryNode[]; onSelect: (name: string) => void }) {
  if (nodes.length === 0) return null;
  return (
    <ul className="space-y-1">
      {nodes.map(node => (
        <li key={node.id}>
          <button
            onClick={() => onSelect(node.name)}
            className="w-full text-left px-2 py-1 text-xs text-slate-600 hover:bg-teal-50 hover:text-teal-700 rounded transition-colors cursor-pointer flex items-center justify-between"
          >
            <span className="flex items-center gap-1">
              <FolderTree className="w-3 h-3" />
              {node.name}
            </span>
            {node.docCount > 0 && <span className="text-[10px] text-slate-400">{node.docCount}</span>}
          </button>
          {node.children && node.children.length > 0 && (
            <div className="ml-4 mt-0.5">
              <CategoryTree nodes={node.children} onSelect={onSelect} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function CollectorTab({ onRefresh }: { onRefresh: () => void }) {
  const [url, setUrl] = useState('');
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState('');
  const [fetching, setFetching] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [watchStatus, setWatchStatus] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [scanResult, setScanResult] = useState<any>(null);

  const handleFetch = async () => {
    if (!url) return;
    setFetching(true);
    setResult(null);
    try {
      const res = await fetch('/api/collector/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, category: category || null, tags: tags.split(',').map(t => t.trim()).filter(Boolean) }),
      });
      const data = await res.json();
      setResult(data);
      if (res.ok) {
        setUrl('');
        onRefresh();
      }
    } catch (e: any) { setResult({ error: e.message }); }
    setFetching(false);
  };

  const handleScan = async () => {
    setScanning(true);
    setScanResult(null);
    try {
      const res = await fetch('/api/collector/scan', { method: 'POST' });
      const data = await res.json();
      setScanResult(data);
      if (res.ok) onRefresh();
    } catch (e: any) { setScanResult({ error: e.message }); }
    setScanning(false);
  };

  const toggleWatch = async (action: string) => {
    try {
      const res = await fetch('/api/collector/watch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        const data = await res.json();
        setWatchStatus(data.status);
      }
    } catch (e) { /* ignore */ }
  };

  return (
    <div className="space-y-4">
      {/* URL Fetch */}
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
          <Globe className="w-4 h-4 text-blue-500" /> URL 采集
        </h3>
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="输入网页 URL (https://...)"
            value={url}
            onChange={e => setUrl(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleFetch()}
            className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={handleFetch}
            disabled={fetching || !url}
            className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 cursor-pointer disabled:opacity-50"
          >
            {fetching ? '采集中...' : '采集'}
          </button>
        </div>
        <div className="flex gap-2 mt-2">
          <input
            type="text"
            placeholder="分类（可选）"
            value={category}
            onChange={e => setCategory(e.target.value)}
            className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <input
            type="text"
            placeholder="标签（逗号分隔，可选）"
            value={tags}
            onChange={e => setTags(e.target.value)}
            className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        {result && (
          <div className={`mt-3 p-2 rounded-lg text-xs ${result.error ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
            {result.error || `✓ 已保存: ${result.title}`}
          </div>
        )}
      </div>

      {/* File Scan */}
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
          <FilePlus className="w-4 h-4 text-green-500" /> 文件扫描
        </h3>
        <div className="flex items-center gap-3">
          <button
            onClick={handleScan}
            disabled={scanning}
            className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 cursor-pointer disabled:opacity-50"
          >
            {scanning ? '扫描中...' : '扫描 assets 目录'}
          </button>
          <button
            onClick={() => toggleWatch(watchStatus?.isWatching ? 'stop' : 'start')}
            className={`px-4 py-2 text-sm rounded-lg cursor-pointer ${
              watchStatus?.isWatching
                ? 'bg-amber-500 text-white hover:bg-amber-600'
                : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
            }`}
          >
            {watchStatus?.isWatching ? '停止监听' : '开始监听'}
          </button>
          {watchStatus && (
            <span className="text-xs text-slate-500">
              {watchStatus.isWatching ? '● 监听中' : '○ 已停止'}
            </span>
          )}
        </div>
        {scanResult && (
          <div className="mt-3 p-2 rounded-lg text-xs bg-slate-50 text-slate-700">
            扫描: {scanResult.scanned} 文件 · 入库: {scanResult.ingested} · 错误: {scanResult.errors?.length || 0}
            {scanResult.errors?.length > 0 && (
              <div className="mt-1 text-red-600">{scanResult.errors.join(', ')}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SettingsTab() {
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch('/api/settings/kv').then(r => r.json()).then(d => setSettings(d.settings || {})).catch(() => {});
  }, []);

  const handleSave = async (key: string, value: string) => {
    try {
      await fetch('/api/settings/kv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, value }),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) { /* ignore */ }
  };

  const settingFields = [
    { key: 'selectedProvider', label: '默认 LLM 提供商', placeholder: 'google-gemini' },
    { key: 'selectedModel', label: '默认聊天模型', placeholder: 'gpt-4o-mini' },
    { key: 'embeddingProvider', label: 'Embedding 提供商', placeholder: 'openai-api' },
    { key: 'embeddingModel', label: 'Embedding 模型', placeholder: 'text-embedding-3-small' },
    { key: 'ragSystemPrompt', label: 'RAG 系统提示词', placeholder: '你是一个基于本地知识库的问答助手...' },
  ];

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
      <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
        <Settings className="w-4 h-4" /> 模型与配置
      </h3>
      {saved && (
        <div className="p-2 rounded-lg text-xs bg-green-50 text-green-700">✓ 已保存</div>
      )}
      {settingFields.map(field => (
        <div key={field.key} className="space-y-1">
          <label className="text-xs font-medium text-slate-700">{field.label}</label>
          <input
            type="text"
            value={settings[field.key] || ''}
            placeholder={field.placeholder}
            onChange={e => setSettings(s => ({ ...s, [field.key]: e.target.value }))}
            onBlur={e => handleSave(field.key, e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
          />
        </div>
      ))}
    </div>
  );
}
