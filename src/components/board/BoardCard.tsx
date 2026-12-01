import React, { useRef, useState } from 'react';
import { Pencil, Trash2, GripHorizontal, Rocket, Loader2, ExternalLink, Code2, Calendar, Clock, AlertCircle, GitFork, GitBranch, Cpu, Bot, ShieldAlert } from 'lucide-react';
import type { Card, CardStatus, Sprint } from '../../types';
import AgentStatusChip from './AgentStatusChip';
import { ROLE_META } from './fleetMeta';
import { confirmDialog, showToast } from '../feedback';
import { orderSprintsForSelect, sprintOptionLabel } from './sprintHelpers';

export const STATUS_ORDER: CardStatus[] = ['backlog', 'todo', 'in_progress', 'review', 'done'];

const nextStatus = (s: CardStatus): CardStatus =>
  STATUS_ORDER[(STATUS_ORDER.indexOf(s) + 1) % STATUS_ORDER.length];

function DueDateBadge({ dueDate }: { dueDate?: string | null }) {
  if (!dueDate) return null;
  const due = new Date(dueDate);
  if (isNaN(due.getTime())) return null;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
  const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));

  const formatShort = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;

  if (diffDays < 0) {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-semibold bg-rose-100 text-rose-700 border border-rose-300 animate-pulse"
        title={`截止时间：${due.toLocaleDateString()}（已逾期 ${Math.abs(diffDays)} 天）`}
      >
        <AlertCircle className="w-2.5 h-2.5 text-rose-600" />
        <span>逾期 {Math.abs(diffDays)}d</span>
      </span>
    );
  }
  if (diffDays === 0) {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-semibold bg-amber-100 text-amber-800 border border-amber-300"
        title={`截止时间：${due.toLocaleDateString()}（今日截止）`}
      >
        <Clock className="w-2.5 h-2.5 text-amber-600" />
        <span>今日截止</span>
      </span>
    );
  }
  if (diffDays === 1) {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-medium bg-blue-50 text-blue-700 border border-blue-200"
        title={`截止时间：${due.toLocaleDateString()}（明日截止）`}
      >
        <Clock className="w-2.5 h-2.5 text-blue-600" />
        <span>明日截止</span>
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-medium bg-slate-50 text-slate-600 border border-slate-200"
      title={`截止时间：${due.toLocaleDateString()}（剩余 ${diffDays} 天）`}
    >
      <Calendar className="w-2.5 h-2.5 text-slate-400" />
      <span>{formatShort(due)}</span>
    </span>
  );
}

interface Props {
  card: Card;
  onEdit: (card: Card, opts?: { openLogs?: boolean }) => void;
  onDelete: (id: string) => Promise<void> | void;
  onStatusChange?: (card: Card, status: CardStatus) => void;
  /** Inline edit on the canvas: click title/description, autosaves on blur/Enter. */
  onInlineSave?: (id: string, patch: Partial<Card>) => Promise<void> | void;
  /** One-click dispatch to the default agent (board executor + working dir). */
  onDispatch?: (card: Card) => Promise<void> | void;
  /** Board sprints — enables the quick sprint dropdown on the card. */
  sprints?: Sprint[];
  /** Sprint reassignment from the card's dropdown (null → Backlog). */
  onSprintChange?: (card: Card, sprintId: string | null) => void;
}

const STATUS_STYLES: Record<string, string> = {
  backlog: 'bg-slate-100 text-slate-600',
  todo: 'bg-blue-100 text-blue-700',
  in_progress: 'bg-amber-100 text-amber-700',
  review: 'bg-purple-100 text-purple-700',
  done: 'bg-emerald-100 text-emerald-700',
};

const PRIORITY_COLORS: Record<number, string> = {
  0: 'border-l-slate-200',
  1: 'border-l-blue-400',
  2: 'border-l-amber-400',
  3: 'border-l-orange-500',
  4: 'border-l-red-500',
};

/** Badge palette by the sprint's own status — matches SprintSidebar's StatusBadge. */
const SPRINT_STYLES: Record<string, string> = {
  active: 'bg-indigo-100 text-indigo-700',
  planned: 'bg-slate-100 text-slate-600',
  completed: 'bg-emerald-100 text-emerald-700',
};

export default function BoardCard({ card, onEdit, onDelete, onStatusChange, onInlineSave, onDispatch, sprints, onSprintChange }: Props) {
  const [editing, setEditing] = useState<'title' | 'desc' | null>(null);
  const [draft, setDraft] = useState('');
  const descAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const orderedSprints = sprints && sprints.length > 0 ? orderSprintsForSelect(sprints) : null;
  const currentSprint = orderedSprints?.find(s => s.id === card.sprint_id) || null;

  const [openingEditor, setOpeningEditor] = useState(false);
  const handleQuickOpenEditor = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setOpeningEditor(true);
    const targetDir = (card as any).execution_target?.cwd || '';
    if (targetDir) {
      window.open(`vscode://file/${encodeURI(targetDir)}`, '_self');
    }
    try {
      const r = await fetch(`/api/boards/${card.board_id}/cards/${card.id}/open-editor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ editor: 'vscode' }),
      });
      const d = await r.json();
      showToast(d.message || '已唤起 VS Code', d.ok ? 'success' : 'info');
    } catch {
      showToast('已发送唤起 VS Code 命令', 'info');
    } finally {
      setOpeningEditor(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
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

  const startEdit = (field: 'title' | 'desc', e: React.MouseEvent) => {
    if (!onInlineSave) return;
    e.stopPropagation();
    setEditing(field);
    setDraft(field === 'title' ? card.title : card.description || '');
  };

  const commitEdit = (field: 'title' | 'desc') => {
    if (editing !== field) return; // blur after Enter-commit — ignore
    setEditing(null);
    const original = field === 'title' ? card.title : card.description || '';
    const next = draft.trim() ? (field === 'title' ? draft.trim() : draft) : original;
    if (next === original || !onInlineSave) return;
    Promise.resolve(onInlineSave(card.id, field === 'title' ? { title: next } : { description: next }))
      .catch((err: any) => showToast(`保存失败：${err?.message || err}`, 'error'));
  };

  const autoGrow = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 140) + 'px';
  };

  return (
    <div className={`h-full bg-white rounded-lg shadow-sm hover:shadow-md transition-shadow border border-slate-200 border-l-4 ${PRIORITY_COLORS[card.priority] || 'border-l-slate-200'} flex flex-col overflow-hidden`}>
      {/* Drag Handle */}
      <div className="card-drag-handle flex items-center justify-between px-2 py-1 bg-slate-50 border-b border-slate-100 cursor-move">
        <GripHorizontal className="w-3.5 h-3.5 text-slate-400" />
        <div className="flex items-center gap-1">
          <AgentStatusChip status={card.agent_status} runId={card.agent_run_id} onOpenLogs={() => onEdit(card, { openLogs: true })} />
          {onDispatch && (
            card.agent_status === 'running' ? (
              <span className="p-1 text-blue-500" title="Agent 执行中…">
                <Loader2 className="w-3 h-3 animate-spin" />
              </span>
            ) : (
              <button
                onClick={(e) => { e.stopPropagation(); void onDispatch(card); }}
                className="p-1 hover:bg-indigo-100 rounded text-indigo-500 hover:text-indigo-700"
                title="一键派发给 Agent（看板默认执行器与目录）"
              >
                <Rocket className="w-3 h-3" />
              </button>
            )
          )}
          <button
            onClick={handleQuickOpenEditor}
            disabled={openingEditor}
            className="p-1 hover:bg-blue-100 rounded text-slate-500 hover:text-blue-700 disabled:opacity-50"
            title="在本地 VS Code 中打开此卡片工作区"
          >
            {openingEditor ? <Loader2 className="w-3 h-3 animate-spin" /> : <Code2 className="w-3 h-3" />}
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); onEdit(card); }}
            className="p-1 hover:bg-slate-200 rounded text-slate-500 hover:text-slate-800"
            title="编辑"
          >
            <Pencil className="w-3 h-3" />
          </button>
          <button
            onClick={handleDelete}
            className="p-1 hover:bg-red-100 rounded text-slate-500 hover:text-red-600"
            title="删除"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 px-2.5 py-2 flex flex-col gap-1.5 min-w-0" onDoubleClick={() => onEdit(card)}>
        {editing === 'title' ? (
          <input
            autoFocus
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => commitEdit('title')}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); commitEdit('title'); }
              if (e.key === 'Escape') setEditing(null);
            }}
            onClick={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            className="text-sm font-medium text-slate-900 w-full border border-indigo-300 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
        ) : (
          <div
            onClick={e => startEdit('title', e)}
            className="group/title flex items-start justify-between gap-1.5 cursor-text hover:bg-indigo-50/70 rounded-md px-1 py-0.5 -mx-1 transition-all"
            title="点击直接修改标题，Enter 或点击空白处保存"
          >
            <h3 className="text-sm font-semibold text-slate-800 line-clamp-2 flex-1 leading-snug">
              {card.title}
            </h3>
            <span className="opacity-0 group-hover/title:opacity-100 text-indigo-500 p-0.5 rounded transition-opacity flex-shrink-0" title="点击直接改名">
              <Pencil className="w-3 h-3" />
            </span>
          </div>
        )}
        {editing === 'desc' ? (
          <textarea
            ref={el => { descAreaRef.current = el; autoGrow(el); }}
            autoFocus
            value={draft}
            rows={2}
            onChange={e => { setDraft(e.target.value); autoGrow(e.target); }}
            onBlur={() => commitEdit('desc')}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commitEdit('desc'); }
              if (e.key === 'Escape') setEditing(null);
            }}
            onClick={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            placeholder="描述（支持 Markdown，可留空）"
            className="text-xs w-full border border-indigo-300 rounded px-1 py-0.5 resize-none focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
        ) : (
          card.description && (
            <p
              onClick={e => startEdit('desc', e)}
              className="text-xs text-slate-500 line-clamp-2 cursor-text hover:bg-indigo-50/60 rounded px-0.5 -mx-0.5 transition-colors"
              title="点击编辑描述，⌘/Ctrl+Enter 或点击空白处保存"
            >
              {card.description}
            </p>
          )
        )}
        {/* Agent live progress & approval callout */}
        {card.agent_run_id && card.agent_status === 'awaiting_approval' && (
          <div
            onClick={(e) => { e.stopPropagation(); onEdit(card, { openLogs: true }); }}
            className="p-1.5 bg-amber-50 border border-amber-300 rounded text-[11px] text-amber-900 flex items-start gap-1.5 cursor-pointer hover:bg-amber-100 transition-colors shadow-xs my-0.5"
            title="触发安全规则拦截，点击立即审查并放行"
          >
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 flex-shrink-0 mt-0.5 animate-pulse" />
            <div className="flex-1 min-w-0">
              <div className="font-semibold flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <span>需人工审批</span>
                  <span className="text-[9px] bg-amber-200/90 text-amber-800 px-1 py-0.2 rounded font-mono">
                    第 {card.run_current_chats ?? 0} 轮
                  </span>
                </span>
                <span className="text-[10px] bg-amber-600 hover:bg-amber-700 text-white px-1.5 py-0.2 rounded font-medium shadow-xs">
                  去放行
                </span>
              </div>
              {card.run_blocked_reason && (
                <p className="text-[10px] text-amber-700 truncate mt-0.5" title={card.run_blocked_reason}>
                  {card.run_blocked_reason.split('\n')[0]}
                </p>
              )}
            </div>
          </div>
        )}

        {card.agent_run_id && card.agent_status === 'running' && (
          <div
            onClick={(e) => { e.stopPropagation(); onEdit(card, { openLogs: true }); }}
            className="p-1.5 bg-blue-50/80 border border-blue-200 rounded text-[10px] text-blue-900 space-y-1 cursor-pointer hover:bg-blue-100/80 transition-colors my-0.5"
            title="点击查看执行中日志与进度"
          >
            <div className="flex items-center justify-between font-medium">
              <span className="flex items-center gap-1 text-blue-800">
                <Bot className="w-3 h-3 text-blue-600" />
                <span className="font-semibold">{card.run_agent_type === 'claude-developer' ? 'Claude 开发助手' : 'Agent 执行中'}</span>
              </span>
              <span className="font-mono text-blue-700 text-[10px]">
                第 {card.run_current_chats ?? 0}/{card.run_max_chats ?? 10} 轮
              </span>
            </div>
            <div className="w-full bg-blue-100 rounded-full h-1 overflow-hidden">
              <div
                className="bg-blue-600 h-1 rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(5, Math.round(((card.run_current_chats ?? 0) / (card.run_max_chats ?? 10)) * 100)))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[9px] text-blue-600 font-mono">
              <span>消耗 {((card.run_current_tokens || 0) / 1000).toFixed(1)}k tokens</span>
              <span className="underline">实时日志 &rarr;</span>
            </div>
          </div>
        )}

        <div className="mt-auto flex items-center gap-1 flex-wrap">
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (onStatusChange) onStatusChange(card, nextStatus(card.status));
            }}
            className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${STATUS_STYLES[card.status]} ${onStatusChange ? 'cursor-pointer hover:ring-2 hover:ring-slate-300' : 'cursor-default'}`}
            title={onStatusChange ? `点击切换状态（当前：${card.status}）` : card.status}
          >
            {card.status.replace('_', ' ')}
          </button>
          <DueDateBadge dueDate={card.due_date} />
          {orderedSprints && onSprintChange && (
            <select
              value={card.sprint_id || ''}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              onDoubleClick={e => e.stopPropagation()}
              onChange={(e) => {
                e.stopPropagation();
                onSprintChange(card, e.target.value || null);
              }}
              className={`text-[10px] px-1.5 py-0.5 rounded font-medium cursor-pointer border-none appearance-none focus:outline-none focus:ring-2 focus:ring-indigo-300 ${
                currentSprint
                  ? SPRINT_STYLES[currentSprint.status] || SPRINT_STYLES.planned
                  : 'bg-slate-50 text-slate-400 border border-dashed border-slate-300'
              }`}
              title={
                currentSprint
                  ? `迭代：${currentSprint.title}${currentSprint.start_date || currentSprint.end_date ? `（${currentSprint.start_date || '?'} → ${currentSprint.end_date || '?'}）` : ''}，点击切换`
                  : '未归属迭代，点击选择（Backlog）'
              }
            >
              <option value="">＋ 迭代</option>
              {orderedSprints.map(s => (
                <option key={s.id} value={s.id}>{sprintOptionLabel(s)}</option>
              ))}
            </select>
          )}
          {card.source && card.source !== 'local' && (
            <span
              className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium border border-blue-200"
              title={card.external_url ? `外部任务：${card.external_url}` : '外部任务'}
            >
              <span>{card.source.includes('feishu') || (card.external_url || '').includes('feishu') ? '飞书' : (card.source.includes('github') ? 'GH' : '外部')}</span>
              {card.external_ref && <span className="opacity-75">{card.external_ref.split(':').pop()}</span>}
              {card.external_url && (
                <a
                  href={card.external_url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={e => e.stopPropagation()}
                  className="hover:text-blue-900"
                  title="在新标签页直接打开外部任务"
                >
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </span>
          )}
          {(card.acceptance?.length ?? 0) > 0 && (
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                card.acceptance_results && card.acceptance_results.length > 0
                  ? card.acceptance_results.every(r => r.passed)
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-amber-50 text-amber-700'
                  : 'bg-slate-100 text-slate-600'
              }`}
              title={card.acceptance_results && card.acceptance_results.length > 0
                ? '验收标准达标情况'
                : `验收标准 ${card.acceptance.length} 条（尚未执行验收）`}
            >
              {card.acceptance_results && card.acceptance_results.length > 0
                ? `✓ ${card.acceptance_results.filter(r => r.passed).length}/${card.acceptance.length}`
                : `● ${card.acceptance.length} 条待验收`}
            </span>
          )}
          {(card.depends_on?.length ?? 0) > 0 && (
            <span
              className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-medium bg-amber-50 text-amber-800 border border-amber-200"
              title={`包含 ${card.depends_on!.length} 个前置依赖卡片（前置全部完成后将自动唤醒派发）`}
            >
              <GitFork className="w-2.5 h-2.5" />
              <span>前置: {card.depends_on!.length}</span>
            </span>
          )}
          {card.agent_role && ROLE_META[card.agent_role] && (
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${ROLE_META[card.agent_role].color}`}
              title={`分配角色：${ROLE_META[card.agent_role].label}`}
            >
              {ROLE_META[card.agent_role].label}
            </span>
          )}
          {card.assigned_node_id && card.assigned_node_id !== 'auto' && (
            <span
              className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200 font-medium max-w-[160px] truncate"
              title={`执行节点: ${card.assigned_node_id}`}
            >
              <Cpu className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">{card.assigned_node_id}</span>
            </span>
          )}
          {card.agent_status === 'completed' && card.acceptance_results && card.acceptance_results.length > 0 && card.acceptance_results.every(r => r.passed) && (
            <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
              ✅ 已达标
            </span>
          )}
          {card.git_branch ? (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono"
              title={`关联 Git 分支: ${card.git_branch}`}
            >
              <GitBranch className="w-2.5 h-2.5" />
              <span>{card.git_branch}</span>
            </span>
          ) : (card.status === 'review' || card.status === 'done' || card.status === 'in_progress') ? (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-dashed border-amber-300 font-sans"
              title="尚未关联 Git 分支，代码已保存在本地，可稍后在卡片中提升关联并推送远端"
            >
              <GitBranch className="w-2.5 h-2.5 text-amber-500" />
              <span>Git待关联</span>
            </span>
          ) : null}
          {(card as any).run_working_dir && (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] px-1 py-0.5 rounded bg-slate-100 text-slate-500 font-mono"
              title={`工程物理路径: ${(card as any).run_working_dir}`}
            >
              <Code2 className="w-2.5 h-2.5 text-slate-400" />
              <span>工程代码</span>
            </span>
          )}
          {card.tags.slice(0, 3).map(t => (
            <span key={t} className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">
              {t}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
