import React, { useState, useEffect } from 'react';
import { Plus, Save, Trash2, Edit2, X, Code2 } from 'lucide-react';

interface TechTemplate {
  id: string;
  name: string;
  templateKey: string;
  prompt: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export default function TechTemplatesPanel() {
  const [templates, setTemplates] = useState<TechTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editForm, setEditForm] = useState<{ name: string; templateKey: string; prompt: string }>({
    name: '', templateKey: '', prompt: ''
  });
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const fetchTemplates = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/tech-templates');
      const data = await res.json();
      setTemplates(data.templates || []);
    } catch (e) {
      console.error('Failed to fetch templates:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchTemplates(); }, []);

  const handleCreate = async () => {
    if (!editForm.name || !editForm.templateKey || !editForm.prompt) return;
    setSaving(true);
    try {
      const res = await fetch('/api/tech-templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editForm)
      });
      const data = await res.json();
      if (data.template) {
        setTemplates(p => [...p, data.template]);
        setShowForm(false);
        setEditForm({ name: '', templateKey: '', prompt: '' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (id: string) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/tech-templates/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editForm)
      });
      const data = await res.json();
      if (data.template) {
        setTemplates(p => p.map(t => t.id === id ? data.template : t));
        setEditingId(null);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setSaving(true);
    try {
      await fetch(`/api/tech-templates/${id}`, { method: 'DELETE' });
      setTemplates(p => p.filter(t => t.id !== id));
      setDeleteConfirm(null);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (tpl: TechTemplate) => {
    setEditingId(tpl.id);
    setEditForm({ name: tpl.name, templateKey: tpl.templateKey, prompt: tpl.prompt });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setShowForm(false);
    setEditForm({ name: '', templateKey: '', prompt: '' });
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
            <Code2 className="w-5 h-5 text-purple-500" />
            技术路线提示词管理
          </h2>
          <p className="text-sm text-slate-500 mt-1">管理开发者助手使用的技术路线模板，支持增删改查</p>
        </div>
        <button
          onClick={() => { setShowForm(true); setEditForm({ name: '', templateKey: '', prompt: '' }); }}
          className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 text-white text-sm font-bold px-4 py-2 rounded-lg cursor-pointer transition-colors"
        >
          <Plus className="w-4 h-4" /> 新建模板
        </button>
      </div>

      {/* Create Form */}
      {showForm && (
        <div className="bg-white border border-purple-200 rounded-xl p-4 mb-6 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-slate-700">新建模板</h3>
            <button onClick={cancelEdit} className="text-slate-400 hover:text-slate-600 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="grid grid-cols-2 gap-3 mb-3">
            <div>
              <label className="text-[10px] text-slate-500 font-bold uppercase">模板名称</label>
              <input value={editForm.name} onChange={(e) => setEditForm(p => ({ ...p, name: e.target.value }))} placeholder="如：Web 全栈" className="w-full bg-slate-50 border border-slate-200 text-sm px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-purple-400" />
            </div>
            <div>
              <label className="text-[10px] text-slate-500 font-bold uppercase">标识 Key</label>
              <input value={editForm.templateKey} onChange={(e) => setEditForm(p => ({ ...p, templateKey: e.target.value }))} placeholder="如：web-fullstack-react" className="w-full bg-slate-50 border border-slate-200 text-sm px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-purple-400 font-mono" />
            </div>
          </div>
          <div>
            <label className="text-[10px] text-slate-500 font-bold uppercase">提示词内容</label>
            <textarea value={editForm.prompt} onChange={(e) => setEditForm(p => ({ ...p, prompt: e.target.value }))} placeholder="技术路线要求：\n- 前端：...\n- 后端：..." rows={6} className="w-full bg-slate-50 border border-slate-200 text-sm px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-purple-400 font-mono whitespace-pre-wrap resize-y" />
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={handleCreate} disabled={saving || !editForm.name || !editForm.templateKey || !editForm.prompt} className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40">
              <Save className="w-3.5 h-3.5" /> 保存
            </button>
            <button onClick={cancelEdit} className="text-xs text-slate-500 hover:text-slate-700 px-3 py-2 cursor-pointer">取消</button>
          </div>
        </div>
      )}

      {/* Templates List */}
      {loading ? (
        <div className="text-center py-12 text-slate-400">加载中...</div>
      ) : templates.length === 0 ? (
        <div className="text-center py-12 text-slate-400">
          <Code2 className="w-8 h-8 mx-auto mb-3 opacity-30" />
          <p className="text-sm">暂无模板，点击「新建模板」添加</p>
        </div>
      ) : (
        <div className="space-y-3">
          {templates.map(tpl => {
            const isEditing = editingId === tpl.id;
            return (
              <div key={tpl.id} className={`bg-white border rounded-xl p-4 transition-all ${isEditing ? 'border-purple-300 shadow-md' : 'border-slate-200 hover:border-slate-300'}`}>
                {isEditing ? (
                  /* Edit Mode */
                  <div>
                    <div className="grid grid-cols-2 gap-3 mb-3">
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase">模板名称</label>
                        <input value={editForm.name} onChange={(e) => setEditForm(p => ({ ...p, name: e.target.value }))} className="w-full bg-slate-50 border border-slate-200 text-sm px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-purple-400" />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase">标识 Key</label>
                        <input value={editForm.templateKey} onChange={(e) => setEditForm(p => ({ ...p, templateKey: e.target.value }))} className="w-full bg-slate-50 border border-slate-200 text-sm px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-purple-400 font-mono" />
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-500 font-bold uppercase">提示词内容</label>
                      <textarea value={editForm.prompt} onChange={(e) => setEditForm(p => ({ ...p, prompt: e.target.value }))} rows={6} className="w-full bg-slate-50 border border-slate-200 text-sm px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-purple-400 font-mono whitespace-pre-wrap resize-y" />
                    </div>
                    <div className="flex gap-2 mt-3">
                      <button onClick={() => handleUpdate(tpl.id)} disabled={saving} className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40">
                        <Save className="w-3.5 h-3.5" /> 保存
                      </button>
                      <button onClick={cancelEdit} className="text-xs text-slate-500 hover:text-slate-700 px-3 py-2 cursor-pointer">取消</button>
                    </div>
                  </div>
                ) : (
                  /* View Mode */
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-800">{tpl.name}</span>
                        <span className="text-[10px] text-slate-400 font-mono bg-slate-100 px-2 py-0.5 rounded">{tpl.templateKey}</span>
                        {tpl.isDefault && <span className="text-[9px] text-purple-600 bg-purple-50 px-1.5 py-0.5 rounded font-bold">默认</span>}
                      </div>
                      <div className="flex items-center gap-1">
                        <button onClick={() => startEdit(tpl)} className="p-1.5 text-slate-400 hover:text-purple-600 hover:bg-purple-50 rounded cursor-pointer transition-colors" title="编辑">
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        {!tpl.isDefault && (
                          <button onClick={() => setDeleteConfirm(tpl.id)} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer transition-colors" title="删除">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <pre className="text-[11px] text-slate-600 whitespace-pre-wrap bg-slate-50 border border-slate-100 rounded-lg p-3 max-h-[100px] overflow-y-auto">{tpl.prompt}</pre>
                    <div className="text-[9px] text-slate-400 mt-1">更新于 {new Date(tpl.updatedAt).toLocaleDateString('zh-CN')}</div>
                  </div>
                )}

                {/* Delete Confirmation */}
                {deleteConfirm === tpl.id && (
                  <div className="mt-3 p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-center justify-between">
                    <span className="text-xs text-rose-700">确定删除模板「{tpl.name}」？此操作不可恢复。</span>
                    <div className="flex gap-2">
                      <button onClick={() => handleDelete(tpl.id)} disabled={saving} className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-1.5 rounded cursor-pointer disabled:opacity-40">确认删除</button>
                      <button onClick={() => setDeleteConfirm(null)} className="text-xs text-slate-500 hover:text-slate-700 px-3 py-1.5 cursor-pointer">取消</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
