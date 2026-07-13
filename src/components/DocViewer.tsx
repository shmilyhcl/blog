/**
 * Document Viewer — renders a Markdown document with full content.
 */
import React, { useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Tag, Link, MessageSquare, BookMarked, Edit3, Share2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface DocViewerProps {
  doc: any | null;
  onBack: () => void;
}

export default function DocViewer({ doc, onBack }: DocViewerProps) {
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [newAnnotation, setNewAnnotation] = useState({ text: '', note: '' });
  const [showAnnotate, setShowAnnotate] = useState(false);

  if (!doc) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-12 text-center">
        <BookMarked className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <p className="text-sm text-slate-500">请选择一个文档查看</p>
        <button onClick={onBack} className="mt-3 px-3 py-1.5 text-xs bg-teal-600 text-white rounded-lg cursor-pointer">
          返回文档列表
        </button>
      </div>
    );
  }

  const handleSaveEdit = async () => {
    try {
      await fetch(`/api/knowledge/docs/${doc.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: editContent }),
      });
      setEditing(false);
      // Refetch
      const res = await fetch(`/api/knowledge/docs/${doc.id}`);
      if (res.ok) {
        const data = await res.json();
        // Update parent via back navigation
        onBack();
      }
    } catch (e) { console.error('Failed to save edit', e); }
  };

  const handleAddAnnotation = async () => {
    if (!newAnnotation.text || !newAnnotation.note) return;
    try {
      await fetch(`/api/knowledge/docs/${doc.id}/annotate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newAnnotation),
      });
      setNewAnnotation({ text: '', note: '' });
      setShowAnnotate(false);
      // Refetch
      const res = await fetch(`/api/knowledge/docs/${doc.id}`);
      if (res.ok) {
        const data = await res.json();
        // Update would need parent callback, for now just refresh view
      }
    } catch (e) { console.error('Failed to add annotation', e); }
  };

  return (
    <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <button onClick={onBack} className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer">
              <ArrowLeft className="w-4 h-4 text-slate-500" />
            </button>
            <div>
              <h2 className="text-base font-semibold text-slate-900">{doc.title}</h2>
              <div className="flex items-center gap-3 mt-1 text-xs text-slate-500">
                <span>{doc.wordCount} 字</span>
                <span>来源: {doc.source === 'url' ? 'URL' : doc.source === 'file' ? '文件' : '手动'}</span>
                {doc.category && <span>分类: {doc.category}</span>}
                <span>{new Date(doc.updatedAt).toLocaleDateString('zh-CN')}</span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => { setEditing(!editing); if (!editing) setEditContent(doc.content); }}
              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer"
              title="编辑"
            >
              <Edit3 className="w-4 h-4 text-slate-500" />
            </button>
            <button
              onClick={() => setShowAnnotate(!showAnnotate)}
              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer"
              title="标注"
            >
              <BookMarked className="w-4 h-4 text-slate-500" />
            </button>
          </div>
        </div>

        {/* Tags */}
        {doc.tags && doc.tags.length > 0 && (
          <div className="flex items-center gap-1.5 mt-3 flex-wrap">
            <Tag className="w-3 h-3 text-slate-400" />
            {doc.tags.map((t: string, i: number) => (
              <span key={i} className="px-2 py-0.5 text-[10px] bg-slate-100 text-slate-600 rounded-full">{t}</span>
            ))}
          </div>
        )}

        {/* Summary */}
        {doc.summary && (
          <div className="mt-3 p-3 bg-teal-50 border border-teal-100 rounded-lg">
            <p className="text-xs text-teal-800">
              <strong>摘要: </strong>{doc.summary}
            </p>
          </div>
        )}
      </div>

      {/* Annotation Form */}
      {showAnnotate && (
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
            <BookMarked className="w-4 h-4" /> 添加标注
          </h3>
          <div className="space-y-2">
            <input
              type="text"
              placeholder="引用文本"
              value={newAnnotation.text}
              onChange={e => setNewAnnotation(a => ({ ...a, text: e.target.value }))}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
            <textarea
              placeholder="标注内容"
              value={newAnnotation.note}
              onChange={e => setNewAnnotation(a => ({ ...a, note: e.target.value }))}
              rows={2}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowAnnotate(false)} className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button onClick={handleAddAnnotation} disabled={!newAnnotation.text || !newAnnotation.note} className="px-3 py-1.5 text-xs bg-teal-600 text-white rounded-lg cursor-pointer disabled:opacity-50">添加</button>
            </div>
          </div>

          {/* Existing Annotations */}
          {doc.annotations && doc.annotations.length > 0 && (
            <div className="mt-4 space-y-2">
              {doc.annotations.map((ann: any) => (
                <div key={ann.id} className="p-2 bg-amber-50 border border-amber-100 rounded-lg">
                  <p className="text-xs text-amber-800 font-medium">"{ann.text}"</p>
                  <p className="text-xs text-amber-700 mt-1">{ann.note}</p>
                  <p className="text-[10px] text-amber-500 mt-1">{new Date(ann.createdAt).toLocaleDateString('zh-CN')}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Edit Mode */}
      {editing ? (
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="flex justify-between items-center mb-3">
            <h3 className="text-sm font-semibold text-slate-800">编辑内容</h3>
            <div className="flex gap-2">
              <button onClick={() => setEditing(false)} className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button onClick={handleSaveEdit} className="px-3 py-1.5 text-xs bg-teal-600 text-white rounded-lg cursor-pointer">保存</button>
            </div>
          </div>
          <textarea
            value={editContent}
            onChange={e => setEditContent(e.target.value)}
            rows={20}
            className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
          />
        </div>
      ) : (
        /* Content View */
        <div className="bg-white rounded-xl border border-slate-200 p-6 prose prose-sm max-w-none prose-headings:text-slate-800 prose-a:text-teal-600 prose-code:text-pink-600 prose-pre:bg-slate-50">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{doc.content}</ReactMarkdown>
        </div>
      )}
    </motion.div>
  );
}
