import { useState, useEffect, useCallback } from 'react';
import { X, RefreshCw, Trash2, Plus, Link2, HardDrive } from 'lucide-react';
import { showToast } from '../feedback';

interface SourceRow {
  id: string;
  board_id: string;
  name: string;
  type: 'cli' | 'local';
  config: any;
  auto_import: number;
  poll_interval_sec: number;
  last_sync_at: string | null;
  last_sync_status: string | null;
  active: number;
}

interface Props {
  boardId: string;
  onClose: () => void;
  /** Called after a sync imports/updates cards so the canvas refreshes instantly. */
  onImported?: () => void;
}

/**
 * Manage external task sources for a board: add CLI connectors (e.g. a Feishu
 * CLI that lists tasks as JSON) or the local memory connector, sync manually,
 * toggle auto-import polling, and delete.
 */
export default function SourcesModal({ boardId, onClose, onImported }: Props) {
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  // new-source form
  const [name, setName] = useState('');
  const [type, setType] = useState<'cli' | 'local'>('cli');
  const [fetchCommand, setFetchCommand] = useState('');
  const [updateTemplate, setUpdateTemplate] = useState('');
  const [autoImport, setAutoImport] = useState(false);
  const [pollInterval, setPollInterval] = useState(300);
  // inline edit state for an existing CLI source
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFetch, setEditFetch] = useState('');
  const [editTemplate, setEditTemplate] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/sources?boardId=${encodeURIComponent(boardId)}`);
      const d = await r.json();
      setSources(d.sources || []);
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => { load(); }, [load]);

  const handleCreate = async () => {
    if (!name.trim()) return;
    const config = type === 'cli'
      ? { fetchCommand: fetchCommand.trim(), updateCommandTemplate: updateTemplate.trim() || undefined }
      : {};
    const r = await fetch('/api/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boardId, name: name.trim(), type, config, autoImport, pollIntervalSec: pollInterval }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      showToast(`创建失败：${d.error || r.status}`, 'error');
      return;
    }
    setName(''); setFetchCommand(''); setUpdateTemplate('');
    showToast('数据源已创建', 'success');
    load();
  };

  const handleSync = async (id: string) => {
    setSyncingId(id);
    try {
      const r = await fetch(`/api/sources/${id}/sync`, { method: 'POST' });
      const d = await r.json();
      if (d.error) showToast(`同步失败：${d.error}`, 'error');
      else showToast(`同步完成：导入 ${d.imported}，更新 ${d.updated ?? 0}，跳过 ${d.skipped}`, 'success');
      if ((d.imported ?? 0) > 0 || (d.updated ?? 0) > 0) onImported?.();
      load();
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggle = async (s: SourceRow) => {
    await fetch(`/api/sources/${s.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: !s.active }),
    });
    load();
  };

  const handleDelete = async (id: string) => {
    await fetch(`/api/sources/${id}`, { method: 'DELETE' });
    load();
  };

  const startEdit = (s: SourceRow) => {
    setEditingId(s.id);
    setEditFetch(String(s.config?.fetchCommand || ''));
    setEditTemplate(String(s.config?.updateCommandTemplate || ''));
  };

  const handleSaveEdit = async (s: SourceRow) => {
    const r = await fetch(`/api/sources/${s.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          fetchCommand: editFetch.trim(),
          updateCommandTemplate: editTemplate.trim() || undefined,
        },
      }),
    });
    if (!r.ok) {
      showToast('保存失败', 'error');
      return;
    }
    setEditingId(null);
    showToast('配置已更新', 'success');
    load();
  };


  async function handleToggleAuto(s: SourceRow) {
    await fetch(`/api/sources/${s.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoImport: !s.auto_import }),
    });
    load();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-[560px] max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
            <Link2 className="w-4 h-4 text-indigo-500" /> 外部任务数据源
          </h3>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-auto p-4 space-y-4">
          {/* Existing sources */}
          {loading ? (
            <div className="text-xs text-slate-400 text-center py-4">加载中…</div>
          ) : sources.length === 0 ? (
            <div className="text-xs text-slate-400 text-center py-4">尚无数据源。下方添加一个连接器，把外部待办导入为本看板卡片。</div>
          ) : sources.map(s => (
            <div key={s.id} className="border border-slate-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {s.type === 'cli' ? <Link2 className="w-3.5 h-3.5 text-indigo-500" /> : <HardDrive className="w-3.5 h-3.5 text-slate-500" />}
                  <span className="text-sm font-medium text-slate-800">{s.name}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">{s.type}</span>
                  {!s.active && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-400">已停用</span>}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handleSync(s.id)}
                    disabled={syncingId === s.id}
                    className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded disabled:opacity-50"
                    title="立即同步"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingId === s.id ? 'animate-spin' : ''}`} />
                  </button>
                  {s.type === 'cli' && (
                    <button
                      onClick={() => (editingId === s.id ? setEditingId(null) : startEdit(s))}
                      className="text-[11px] px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50"
                      title="编辑连接器命令"
                    >
                      {editingId === s.id ? '取消' : '编辑'}
                    </button>
                  )}
                  <button
                    onClick={() => handleToggle(s)}
                    className="text-[11px] px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50"
                  >
                    {s.active ? '停用' : '启用'}
                  </button>
                  <button
                    onClick={() => handleDelete(s.id)}
                    className="p-1.5 text-rose-500 hover:bg-rose-50 rounded"
                    title="删除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {editingId === s.id ? (
                <div className="space-y-1.5">
                  <input value={editFetch} onChange={e => setEditFetch(e.target.value)}
                         placeholder="fetchCommand"
                         className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                  <input value={editTemplate} onChange={e => setEditTemplate(e.target.value)}
                         placeholder="updateCommandTemplate（可选）：{ref} {status} {summary}"
                         className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                  <button onClick={() => handleSaveEdit(s)}
                          className="text-[11px] bg-indigo-600 text-white px-2 py-1 rounded hover:bg-indigo-700">
                    保存配置
                  </button>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono break-all">
                  {s.type === 'cli' ? s.config?.fetchCommand : '本地项目记忆连接器'}
                </div>
              )}
              <div className="text-[11px] flex items-center gap-2">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!s.auto_import}
                    onChange={() => handleToggleAuto(s)}
                  />
                  自动导入（每 {s.poll_interval_sec}s 轮询）
                </label>
                {s.last_sync_at && (
                  <span className={s.last_sync_status?.startsWith('error') ? 'text-rose-600' : 'text-emerald-600'}>
                    上次同步：{new Date(s.last_sync_at).toLocaleTimeString()} · {s.last_sync_status}
                  </span>
                )}
              </div>
            </div>
          ))}

          {/* New source form */}
          <div className="border border-dashed border-slate-300 rounded-lg p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-600 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> 新增数据源</div>
            <div className="flex gap-2">
              <input value={name} onChange={e => setName(e.target.value)} placeholder="名称（如：飞书任务）"
                     className="flex-1 text-sm border border-slate-300 rounded px-2 py-1" />
              <select value={type} onChange={e => setType(e.target.value as 'cli' | 'local')}
                      className="text-sm border border-slate-300 rounded px-2 py-1 bg-white">
                <option value="cli">CLI 连接器（飞书 CLI 等）</option>
                <option value="local">本地项目记忆</option>
              </select>
            </div>
            {type === 'cli' && (
              <>
                <input value={fetchCommand} onChange={e => setFetchCommand(e.target.value)}
                       placeholder='fetchCommand：输出 JSON 数组，如 feishu-cli task list --json'
                       className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                <input value={updateTemplate} onChange={e => setUpdateTemplate(e.target.value)}
                       placeholder='updateCommandTemplate（可选）：{ref} {status} {summary} 占位'
                       className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
              </>
            )}
            {type === 'cli' && (
              <div className="flex items-center gap-3 text-[11px] text-slate-500">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={autoImport} onChange={e => setAutoImport(e.target.checked)} />
                  自动导入
                </label>
                <label className="flex items-center gap-1">
                  轮询间隔
                  <input type="number" min={60} value={pollInterval}
                         onChange={e => setPollInterval(Number(e.target.value) || 300)}
                         className="w-20 border border-slate-300 rounded px-1 py-0.5" /> 秒
                </label>
              </div>
            )}
            <button onClick={handleCreate}
                    className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded hover:bg-indigo-700">
              创建并启用
            </button>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            CLI 连接器约定：fetchCommand 输出 <code>[{"{ref, title, description, url}"}]</code> JSON；
            已完成的卡片会通过 updateCommandTemplate（支持 <code>{"{ref} {status} {summary}"}</code>）回写外部系统。
            外部知识库（MetaRag）在「知识库 → 设置」中配置 metarag_base_url / metarag_api_key。
          </p>
        </div>
      </div>
    </div>
  );
}
