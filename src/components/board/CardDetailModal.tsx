import { useState } from 'react';
import { X, Trash2, Rocket, Loader2, CheckCircle2, XCircle } from 'lucide-react';
import type { Board, Card, Sprint } from '../../types';
import { useCardDispatch } from './hooks/useCardDispatch';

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
  const { dispatch, agentStatus, agentSummary } = useCardDispatch(board.id, card);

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

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-lg shadow-xl w-[600px] max-h-[85vh] overflow-auto flex flex-col"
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
          <div>
            <label className="text-xs text-slate-500">描述（Markdown）</label>
            <textarea
              value={description} onChange={e => setDescription(e.target.value)}
              rows={6}
              className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full font-mono"
            />
          </div>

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
