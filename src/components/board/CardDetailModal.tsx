import { useState, useEffect, useCallback, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X, Trash2, Rocket, Loader2, CheckCircle2, XCircle, Eye, Edit3, Plus, Square, Sparkles } from 'lucide-react';
import type { Board, Card, Sprint } from '../../types';
import { useCardDispatch } from './hooks/useCardDispatch';
import { useCardChecklist } from './hooks/useCardChecklist';
import { confirmDialog, showToast } from '../feedback';
import { orderSprintsForSelect, sprintOptionLabel } from './sprintHelpers';

interface AgentInfo {
  id: string; name: string; available: boolean; deep: boolean; description: string;
}

const SENDER_TONES: Record<string, string> = {
  result: 'text-emerald-700',
  error: 'text-rose-700',
  system: 'text-slate-500',
  user: 'text-indigo-700',
  assistant: 'text-slate-800',
};

function LogList({ logs, tone, autoScroll }: { logs: Array<{ sender?: string; message?: string; timestamp?: string }>; tone?: 'error'; autoScroll?: boolean }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (autoScroll && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [logs, autoScroll]);
  if (logs.length === 0) {
    return <div className="mt-2 text-slate-400 italic text-[11px]">（无日志）</div>;
  }
  return (
    <div ref={boxRef} className="mt-2 max-h-64 overflow-auto bg-slate-900 text-slate-100 rounded p-2 font-mono text-[11px] leading-snug">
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
  /** Opened via a 日志 affordance — auto-expand the run's logs (live stream
   *  while running, expanded details once finished). */
  autoOpenLogs?: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Card>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onUpdateBoard?: (patch: { working_dir?: string | null }) => Promise<void>;
}

export default function CardDetailModal({ card, board, sprints, autoOpenLogs, onClose, onSave, onDelete, onUpdateBoard }: Props) {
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
  const { items, addItem, toggleItem, updateItem, deleteItem } = useCardChecklist(board.id, card.id);
  const [agents, setAgents] = useState<AgentInfo[]>([{ id: 'claude', name: 'Claude Code', available: true, deep: true, description: '' }]);
  const [executor, setExecutor] = useState('claude');
  const [decomposing, setDecomposing] = useState(false);
  const [decomposePlan, setDecomposePlan] = useState('');
  const [workingDirDraft, setWorkingDirDraft] = useState(board.working_dir || '');

  // Scan available local agent CLIs once per modal open.
  useEffect(() => {
    fetch('/api/agents').then(r => r.json()).then(d => {
      if (Array.isArray(d.agents) && d.agents.length > 0) {
        setAgents(d.agents);
        const firstAvailable = d.agents.find((a: AgentInfo) => a.available);
        if (firstAvailable) setExecutor(firstAvailable.id);
      }
    }).catch(() => { /* keep claude default */ });
  }, []);

  const handleDecompose = async () => {
    setDecomposing(true);
    setDecomposePlan('');
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/decompose`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '拆解失败');
      setDecomposePlan(`实现思路：${d.plan}\n待办 ${d.todos.length} 项 / 验收标准 ${d.acceptance.length} 条（已写入子任务清单）`);
      showToast('拆解完成，已写入待办清单', 'success');
    } catch (e: any) {
      // Keep the error visible in the plan box — toasts disappear.
      setDecomposePlan(`❌ 拆解失败：${e?.message || e}\n请确认已在「设置」中配置可用的 LLM 供应商后重试。`);
      showToast(`拆解失败：${e?.message || e}`, 'error', 8000);
    } finally {
      setDecomposing(false);
    }
  };

  const saveWorkingDir = async () => {
    if (!onUpdateBoard) return;
    const next = workingDirDraft.trim();
    if (next === (board.working_dir || '')) return;
    try {
      await onUpdateBoard({ working_dir: next || null });
      showToast(next ? '项目目录已保存' : '项目目录已清空', 'success');
    } catch (e: any) {
      showToast(`保存目录失败：${e?.message || e}`, 'error');
    }
  };


  // ── 自动保存：字段变更 600ms 防抖后直接 PATCH，无需"保存"按钮 ──────────────
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const lastSavedRef = useRef<string>('');
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // checklist item inline rename
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemDraft, setItemDraft] = useState('');

  const buildPayload = () => ({
    title: title.trim() || card.title,
    description: description || null,
    status,
    priority,
    sprint_id: sprintId || null,
    tags: tagsText.split(',').map(t => t.trim()).filter(Boolean),
  });

  useEffect(() => {
    const payload = buildPayload();
    const serialized = JSON.stringify(payload);
    if (!lastSavedRef.current) {
      // First render: baseline = current field values, nothing to save yet.
      lastSavedRef.current = serialized;
      return;
    }
    if (serialized === lastSavedRef.current) return;
    setSaveState('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        await onSave(payload);
        lastSavedRef.current = serialized;
        setSaveState('saved');
        setTimeout(() => setSaveState(v => (v === 'saved' ? 'idle' : v)), 1600);
      } catch (err: any) {
        setSaveState('error');
        showToast(`自动保存失败：${err?.message || err}`, 'error', 8000);
      }
    }, 600);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, description, status, priority, tagsText, sprintId]);

  const commitItemRename = (itemId: string, original: string) => {
    setEditingItemId(null);
    const next = itemDraft.trim();
    if (!next || next === original) return;
    updateItem(itemId, { title: next }).catch((err: any) =>
      showToast(`重命名失败：${err?.message || err}`, 'error'));
  };


  const handleDelete = async () => {
    const ok = await confirmDialog({
      title: '删除卡片？',
      message: `「${card.title}」将被删除，不可恢复。`,
      danger: true,
      confirmText: '删除',
    });
    if (!ok) return;
    try {
      await onDelete(card.id);
      showToast('卡片已删除', 'success');
    } catch (err: any) {
      showToast(`删除失败：${err?.message || err}`, 'error');
    }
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

  // ── Live run logs ─────────────────────────────────────────────────────────
  // While the run is executing, poll its log stream so the modal shows
  // progress instead of a black box; once the run leaves `running`, the last
  // live snapshot seeds the finished-state details section (no refetch).
  const [liveLogs, setLiveLogs] = useState<Array<{ sender?: string; message?: string; timestamp?: string }> | null>(null);
  useEffect(() => {
    if (agentStatus !== 'running') return;
    let alive = true;
    const tick = async () => {
      const ls = await fetchLogs();
      if (alive && ls) setLiveLogs(ls);
    };
    void tick();
    const timer = setInterval(tick, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [agentStatus, fetchLogs]);

  useEffect(() => {
    if (agentStatus !== 'running' && liveLogs) {
      setLogs(prev => prev ?? liveLogs);
    }
  }, [agentStatus, liveLogs]);

  // 日志 affordance entry: auto-expand the finished-state details (running
  // state renders the live stream unconditionally, nothing to expand).
  const completedDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const failedDetailsRef = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    if (!autoOpenLogs) return;
    if (agentStatus !== 'completed' && agentStatus !== 'failed') return;
    const el = agentStatus === 'failed' ? failedDetailsRef.current : completedDetailsRef.current;
    if (el && !el.open) {
      el.open = true;
      void handleToggleLogs(true);
    }
  }, [autoOpenLogs, agentStatus]);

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
              onClick={handleDelete}
              className="p-1.5 text-rose-500 hover:text-rose-700 rounded hover:bg-rose-50"
              title="删除"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100" title="关闭（修改已自动保存）">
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
                {orderSprintsForSelect(sprints).map(s => (
                  <option key={s.id} value={s.id}>{sprintOptionLabel(s)}</option>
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
                  {editingItemId === it.id ? (
                    <input
                      autoFocus
                      value={itemDraft}
                      onChange={e => setItemDraft(e.target.value)}
                      onBlur={() => commitItemRename(it.id, it.title)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); commitItemRename(it.id, it.title); }
                        if (e.key === 'Escape') setEditingItemId(null);
                      }}
                      className="flex-1 text-sm border border-indigo-300 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    />
                  ) : (
                    <span
                      onClick={() => { setEditingItemId(it.id); setItemDraft(it.title); }}
                      className={`flex-1 text-sm cursor-text hover:bg-indigo-50/60 rounded px-0.5 -mx-0.5 transition-colors ${it.done ? 'line-through text-slate-400' : 'text-slate-700'}`}
                      title="点击重命名，Enter 或点击空白处保存"
                    >
                      {it.title}
                    </span>
                  )}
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
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-semibold text-slate-700">
                Agent · <span className="font-mono text-slate-500">{board.agent_type}</span>
              </h4>
              <select
                value={executor}
                onChange={e => setExecutor(e.target.value)}
                className="text-xs border border-slate-300 rounded px-1.5 py-0.5 bg-white"
                title="选择本地 Agent CLI（扫描 PATH 检测可用性）"
              >
                {agents.map(a => (
                  <option key={a.id} value={a.id} disabled={!a.available}>
                    {a.available ? '●' : '○'} {a.name}{a.available ? '' : '（未安装）'}
                  </option>
                ))}
              </select>
            </div>

            {/* AI 拆解：待办清单 + 验收标准 */}
            <div className="mb-3 flex items-center gap-2">
              <button
                onClick={handleDecompose}
                disabled={decomposing}
                className="text-xs px-2 py-1 rounded border border-teal-300 text-teal-700 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 flex items-center gap-1"
                title="用模型把卡片拆解为待办清单 + 验收标准（可结合外部知识库）"
              >
                {decomposing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                AI 拆解
              </button>
              {(card.acceptance?.length ?? 0) > 0 && (
                <span className="text-[11px] text-slate-500">已配置 {card.acceptance.length} 条验收标准</span>
              )}
            </div>
            {decomposePlan && (
              <div className="mb-3 text-[11px] text-slate-600 bg-teal-50 border border-teal-200 rounded p-2 whitespace-pre-wrap">
                {decomposePlan}
              </div>
            )}
            {(card.acceptance?.length ?? 0) > 0 && (
              <div className="mb-3">
                <div className="text-[11px] font-semibold text-slate-500 mb-1">验收标准</div>
                <ul className="text-[11px] text-slate-600 space-y-0.5">
                  {(card.acceptance || []).map((a, i) => {
                    const verdict = card.acceptance_results?.find(r => r.criterion === a)
                      ?? card.acceptance_results?.[i];
                    return (
                      <li key={i} className="flex items-start gap-1">
                        {verdict ? (
                          verdict.passed
                            ? <CheckCircle2 className="w-3 h-3 text-emerald-500 mt-0.5 flex-shrink-0" />
                            : <XCircle className="w-3 h-3 text-rose-500 mt-0.5 flex-shrink-0" />
                        ) : (
                          <span className="text-slate-300 mt-0.5 flex-shrink-0">○</span>
                        )}
                        <span>
                          {a}
                          {verdict && !verdict.passed && verdict.reason && (
                            <span className="text-rose-500"> — {verdict.reason}</span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {card.source && card.source !== 'local' && (
              <div className="mb-3 text-[11px] text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-2 py-1">
                导入自外部数据源{card.external_url ? <> · <a href={card.external_url} target="_blank" rel="noreferrer" className="underline">查看来源</a></> : null}
              </div>
            )}

            {/* 项目目录：派发的 Agent 在此目录内工作 */}
            <div className="mb-3">
              <div className="text-[11px] font-semibold text-slate-500 mb-1">项目目录（派发时 Agent 的工作目录）</div>
              <div className="flex gap-1">
                <input
                  value={workingDirDraft}
                  onChange={e => setWorkingDirDraft(e.target.value)}
                  onBlur={saveWorkingDir}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveWorkingDir(); } }}
                  placeholder="留空则使用 agent-projects 沙箱"
                  className="flex-1 text-[11px] font-mono border border-slate-300 rounded px-2 py-1"
                />
              </div>
            </div>

            {agentStatus === 'idle' && (
              <button
                onClick={() => dispatch(executor, workingDirDraft || null)}
                className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded hover:bg-indigo-700 flex items-center gap-1.5"
              >
                <Rocket className="w-3.5 h-3.5" /> 发送给 Agent
              </button>
            )}
            {agentStatus === 'running' && (
              <div className="text-xs text-blue-700 space-y-1">
                <div className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>执行中…</span>
                  <span className="text-slate-400">
                    {liveLogs && liveLogs.length > 0 ? `日志 ${liveLogs.length} 条 · 每 3s 刷新` : '等待首批日志…'}
                  </span>
                </div>
                {liveLogs && liveLogs.length > 0 && (
                  <LogList logs={liveLogs} autoScroll />
                )}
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
                <details ref={completedDetailsRef} onToggle={e => handleToggleLogs((e.target as HTMLDetailsElement).open)} className="group">
                  <summary className="cursor-pointer text-indigo-600 hover:text-indigo-800 select-none">
                    {logsLoading ? '加载日志…' : '查看完整日志'}
                  </summary>
                  {logs !== null && (
                    <LogList logs={logs} />
                  )}
                </details>
                <button onClick={() => dispatch(executor, workingDirDraft || null)} className="text-indigo-600 hover:underline">再次执行</button>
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
                <details ref={failedDetailsRef} onToggle={e => handleToggleLogs((e.target as HTMLDetailsElement).open)} className="group">
                  <summary className="cursor-pointer text-rose-600 hover:text-rose-800 select-none">
                    {logsLoading ? '加载日志…' : '查看完整日志'}
                  </summary>
                  {logs !== null && (
                    <LogList logs={logs} tone="error" />
                  )}
                </details>
                <button onClick={() => dispatch(executor, workingDirDraft || null)} className="text-indigo-600 hover:underline">重试</button>
              </div>
            )}
          </section>
        </div>

        <footer className="px-4 py-3 border-t border-slate-200 flex justify-between items-center">
          <span className={`text-[11px] flex items-center gap-1 ${
            saveState === 'error' ? 'text-rose-600' : 'text-slate-400'
          }`}>
            {saveState === 'saving' && <><Loader2 className="w-3 h-3 animate-spin" /> 保存中…</>}
            {saveState === 'saved' && <>✓ 已自动保存</>}
            {saveState === 'error' && <>保存失败，请重试</>}
            {saveState === 'idle' && <>修改会自动保存</>}
          </span>
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded">关闭</button>
        </footer>
      </div>
    </div>
  );
}
