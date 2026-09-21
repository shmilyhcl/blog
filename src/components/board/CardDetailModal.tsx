import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X, Trash2, Rocket, Loader2, CheckCircle2, XCircle, Eye, Edit3, Plus, Square } from 'lucide-react';
import type { Board, Card, Sprint } from '../../types';
import { useCardDispatch } from './hooks/useCardDispatch';
import { useCardChecklist } from './hooks/useCardChecklist';

const SENDER_TONES: Record<string, string> = {
  result: 'text-emerald-700',
  error: 'text-rose-700',
  system: 'text-slate-500',
  user: 'text-indigo-700',
  assistant: 'text-slate-800',
};

function LogList({ logs, tone }: { logs: Array<{ sender?: string; message?: string; timestamp?: string }>; tone?: 'error' }) {
  if (logs.length === 0) {
    return <div className="mt-2 text-slate-400 italic text-[11px]">（无日志）</div>;
  }
  return (
    <div className="mt-2 max-h-64 overflow-auto bg-slate-900 text-slate-100 rounded p-2 font-mono text-[11px] leading-snug">
      {logs.map((l, i) => {
        const sender = l.sender ?? '';
        const color = tone === 'error' && sender === 'error' ? 'text-rose-400' : (SENDER_TONES[sender] ?? 'text-slate-300');
        return (
          <div key={i} className="flex gap-2">
            <span className="text-slate-500 w-16 flex-shrink-0">{sender || '—'}</span>
            <span className={`${color} whitespace-pre-wrap break-all flex-1`}>{l.message ?? ''}</span>
          </div>
        );
      })}
    </div>
  );
}

interface Props {
  card: Card;
  board: Board;
  sprints: Sprint[];
  onClose: () => void;
  onSave: (patch: Partial<Card>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export default function CardDetailModal({ card, board, sprints, onClose, onSave, onDelete }: Props) {
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description || '');
  const [status, setStatus] = useState(card.status);
  const [priority, setPriority] = useState(card.priority);
  const [tagsText, setTagsText] = useState(card.tags.join(', '));
  const [sprintId, setSprintId] = useState(card.sprint_id || '');
  const [previewMode, setPreviewMode] = useState(false);
  const [newItem, setNewItem] = useState('');
  const [logs, setLogs] = useState<Array<{ sender?: string; message?: string; timestamp?: string }> | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const { dispatch, agentStatus, agentSummary, fetchLogs } = useCardDispatch(board.id, card);
  const { items, addItem, toggleItem, deleteItem } = useCardChecklist(board.id, card.id);

  const handleSave = async () => {
    await onSave({
      title,
      description: description || null,
      status,
      priority,
      sprint_id: sprintId || null,
      tags: tagsText.split(',').map(t => t.trim()).filter(Boolean),
    });
    onClose();
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItem.trim()) return;
    await addItem(newItem.trim());
    setNewItem('');
  };

  const handleToggleLogs = async (open: boolean) => {
    if (open && logs === null && !logsLoading) {
      setLogsLoading(true);
      const result = await fetchLogs();
      setLogs(result ?? []);
      setLogsLoading(false);
    }
  };

  const doneCount = items.filter(i => i.done).length;

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-lg shadow-xl w-[640px] max-h-[85vh] overflow-auto flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
          <input
            value={title} onChange={e => setTitle(e.target.value)}
            className="flex-1 font-semibold text-slate-900 outline-none bg-transparent"
          />
          <div className="flex items-center gap-1">
            <button
              onClick={() => { if (confirm('Delete this card?')) { onDelete(card.id); onClose(); } }}
              className="p-1.5 text-rose-500 hover:text-rose-700 rounded hover:bg-rose-50"
              title="删除"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100">
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        <div className="p-4 flex flex-col gap-3 overflow-y-auto">
          {/* 元数据 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">状态</label>
              <select value={status} onChange={e => setStatus(e.target.value as any)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full">
                <option value="backlog">backlog</option>
                <option value="todo">todo</option>
                <option value="in_progress">in_progress</option>
                <option value="review">review</option>
                <option value="done">done</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500">优先级（0-4）</label>
              <input
                type="number" min={0} max={4} value={priority}
                onChange={e => setPriority(Number(e.target.value))}
                className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">Sprint</label>
              <select value={sprintId} onChange={e => setSprintId(e.target.value)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full">
                <option value="">Backlog（无 Sprint）</option>
                {sprints.map(s => (
                  <option key={s.id} value={s.id}>{s.title || '未命名'}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500">标签（逗号分隔）</label>
              <input
                value={tagsText} onChange={e => setTagsText(e.target.value)}
                className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full"
              />
            </div>
          </div>

          {/* 描述 + Markdown 预览 */}
          <section>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-slate-500">描述（Markdown）</label>
              <button
                onClick={() => setPreviewMode(v => !v)}
                className="text-[10px] text-slate-500 hover:text-slate-700 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100"
              >
                {previewMode ? <><Edit3 className="w-3 h-3" /> 编辑</> : <><Eye className="w-3 h-3" /> 预览</>}
              </button>
            </div>
            {previewMode ? (
              <div className="prose prose-sm max-w-none bg-slate-50 border border-slate-200 rounded p-3 min-h-[8rem] text-sm">
                {description ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{description}</ReactMarkdown>
                ) : (
                  <p className="text-slate-400 italic">（无描述）</p>
                )}
              </div>
            ) : (
              <textarea
                value={description} onChange={e => setDescription(e.target.value)}
                rows={6}
                className="px-2 py-1.5 border border-slate-300 rounded text-sm w-full font-mono"
                placeholder="支持 Markdown：标题、列表、代码块、表格…"
              />
            )}
          </section>

          {/* Checklist 子任务 */}
          <section>
            <label className="text-xs text-slate-500 mb-1 block">
              子任务 ({doneCount}/{items.length})
            </label>
            <div className="space-y-1 mb-2">
              {items.map(it => (
                <div key={it.id} className="flex items-center gap-2 group">
                  <button
                    onClick={() => toggleItem(it.id, !it.done)}
                    className="flex-shrink-0 text-slate-400 hover:text-slate-700"
                  >
                    {it.done
                      ? <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      : <Square className="w-4 h-4" />}
                  </button>
                  <span className={`flex-1 text-sm ${it.done ? 'line-through text-slate-400' : 'text-slate-700'}`}>
                    {it.title}
                  </span>
                  <button
                    onClick={() => deleteItem(it.id)}
                    className="opacity-0 group-hover:opacity-100 p-0.5 text-rose-500 hover:text-rose-700"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddItem} className="flex gap-1">
              <input
                value={newItem} onChange={e => setNewItem(e.target.value)}
                placeholder="添加子任务…"
                className="flex-1 text-sm border border-slate-300 rounded px-2 py-1"
              />
              <button type="submit" className="px-2 py-1 bg-slate-900 text-white rounded hover:bg-slate-700">
                <Plus className="w-3 h-3" />
              </button>
            </form>
          </section>

          {/* Agent 区块 */}
          <section className="border-t border-slate-200 pt-3 mt-1">
            <h4 className="text-xs font-semibold text-slate-700 mb-2">
              Agent · <span className="font-mono text-slate-500">{board.agent_type}</span>
            </h4>
            {agentStatus === 'idle' && (
              <button
                onClick={dispatch}
                className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded hover:bg-indigo-700 flex items-center gap-1.5"
              >
                <Rocket className="w-3.5 h-3.5" /> 发送给 Agent
              </button>
            )}
            {agentStatus === 'running' && (
              <div className="text-xs text-blue-700 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>执行中…</span>
                <a href="#/console" className="underline">查看日志</a>
              </div>
            )}
            {agentStatus === 'completed' && (
              <div className="text-xs space-y-2">
                <div className="text-emerald-700 font-medium flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> 已完成
                </div>
                {agentSummary && (
                  <div className="text-slate-600 bg-slate-50 border border-slate-200 p-2 rounded whitespace-pre-wrap">
                    {agentSummary}
                  </div>
                )}
                <details onToggle={e => handleToggleLogs((e.target as HTMLDetailsElement).open)} className="group">
                  <summary className="cursor-pointer text-indigo-600 hover:text-indigo-800 select-none">
                    {logsLoading ? '加载日志…' : '查看完整日志'}
                  </summary>
                  {logs !== null && (
                    <LogList logs={logs} />
                  )}
                </details>
                <button onClick={dispatch} className="text-indigo-600 hover:underline">再次执行</button>
              </div>
            )}
            {agentStatus === 'failed' && (
              <div className="text-xs space-y-2">
                <div className="text-rose-700 font-medium flex items-center gap-1">
                  <XCircle className="w-3 h-3" /> 失败
                </div>
                {agentSummary && (
                  <div className="text-slate-600 bg-rose-50 border border-rose-200 p-2 rounded whitespace-pre-wrap">
                    {agentSummary}
                  </div>
                )}
                <details onToggle={e => handleToggleLogs((e.target as HTMLDetailsElement).open)} className="group">
                  <summary className="cursor-pointer text-rose-600 hover:text-rose-800 select-none">
                    {logsLoading ? '加载日志…' : '查看完整日志'}
                  </summary>
                  {logs !== null && (
                    <LogList logs={logs} tone="error" />
                  )}
                </details>
                <button onClick={dispatch} className="text-indigo-600 hover:underline">重试</button>
              </div>
            )}
          </section>
        </div>

        <footer className="px-4 py-3 border-t border-slate-200 flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded">取消</button>
          <button onClick={handleSave} className="px-3 py-1.5 text-sm bg-indigo-600 text-white rounded hover:bg-indigo-700">保存</button>
        </footer>
      </div>
    </div>
  );
}
