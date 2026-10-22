import { useState } from 'react';
import { useBoardStats } from './hooks/useBoardStats';
import { Play, CheckCircle2, Calendar, Plus } from 'lucide-react';
import { showToast } from '../feedback';
import type { Sprint, SprintStatus } from '../../types';

/**
 * Sprint 数据与操作由父组件（BoardWorkspace）经 props 注入——看板内
 * 单一 useSprints 实例，避免侧栏与画布各持一份过期副本（卡片迭代下拉
 * 依赖同一份 sprints）。
 */
export default function SprintSidebar({
  boardId, onSprintSelect, selectedSprintId,
  sprints, createSprint, activateSprint, completeSprint,
}: {
  boardId: string;
  onSprintSelect?: (id: string | null) => void;
  selectedSprintId?: string | null;
  sprints: Sprint[];
  createSprint: (input: { title?: string; start_date?: string | null; end_date?: string | null }) => Promise<unknown>;
  activateSprint: (id: string) => Promise<unknown>;
  completeSprint: (id: string) => Promise<unknown>;
}) {
  const { stats } = useBoardStats(boardId);
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  const handleCreate = async () => {
    try {
      await createSprint({
        title: title || `Sprint ${sprints.length + 1}`,
        start_date: start || null,
        end_date: end || null,
      });
      setTitle(''); setStart(''); setEnd(''); setShowForm(false);
      showToast('Sprint 已创建', 'success');
    } catch (err: any) {
      showToast(`创建 Sprint 失败：${err?.message || err}`, 'error');
    }
  };

  const handleActivate = async (id: string) => {
    try {
      await activateSprint(id);
    } catch (err: any) {
      showToast(`激活 Sprint 失败：${err?.message || err}`, 'error');
    }
  };

  const handleComplete = async (id: string) => {
    try {
      await completeSprint(id);
    } catch (err: any) {
      showToast(`完成 Sprint 失败：${err?.message || err}`, 'error');
    }
  };

  const sprintStatsMap = new Map((stats?.sprints ?? []).map(s => [s.id, s]));

  return (
    <aside className="w-72 border-l border-slate-200 bg-white p-3 overflow-y-auto flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">Sprints</h3>
        <button
          onClick={() => setShowForm(v => !v)}
          className="p-1 text-slate-500 hover:text-slate-700 rounded hover:bg-slate-100"
          title="新建 Sprint"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={(e) => { e.preventDefault(); handleCreate(); }}
          className="flex flex-col gap-2 p-2 border border-slate-200 rounded-lg bg-slate-50"
        >
          <input
            value={title} onChange={e => setTitle(e.target.value)}
            placeholder="标题（可空）"
            className="px-2 py-1 text-xs border border-slate-300 rounded"
          />
          <input
            type="date" value={start} onChange={e => setStart(e.target.value)}
            className="px-2 py-1 text-xs border border-slate-300 rounded"
          />
          <input
            type="date" value={end} onChange={e => setEnd(e.target.value)}
            className="px-2 py-1 text-xs border border-slate-300 rounded"
          />
          <button type="submit" className="text-xs bg-slate-900 text-white rounded py-1 hover:bg-slate-700">
            创建
          </button>
        </form>
      )}

      <button
        onClick={() => onSprintSelect?.(null)}
        className={`text-left text-xs px-2 py-1.5 rounded ${
          !selectedSprintId ? 'bg-slate-200 text-slate-900 font-medium' : 'text-slate-600 hover:bg-slate-100'
        }`}
      >
        全部 / Backlog
      </button>

      {stats?.metrics && (
        <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70 text-xs">
          <div className="font-semibold text-slate-700 mb-2 flex items-center justify-between">
            <span>交付效能度量</span>
            <span className="text-[10px] text-slate-400 font-normal">最近统计</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="bg-white p-1.5 rounded border border-slate-100 shadow-2xs">
              <div className="text-slate-400 text-[10px]">平均交付耗时</div>
              <div className="font-bold text-slate-800 text-sm mt-0.5">
                {stats.metrics.avgCycleTimeHours > 0 ? `${stats.metrics.avgCycleTimeHours}h` : '—'}
              </div>
            </div>
            <div className="bg-white p-1.5 rounded border border-slate-100 shadow-2xs">
              <div className="text-slate-400 text-[10px]">近7天吞吐量</div>
              <div className="font-bold text-indigo-600 text-sm mt-0.5">
                {stats.metrics.throughputPast7Days} 张
              </div>
            </div>
            <div className="bg-white p-1.5 rounded border border-slate-100 shadow-2xs">
              <div className="text-slate-400 text-[10px]">验收通过率</div>
              <div className="font-bold text-emerald-600 text-sm mt-0.5">
                {stats.metrics.acceptancePassRate}%
              </div>
            </div>
            <div className="bg-white p-1.5 rounded border border-slate-100 shadow-2xs">
              <div className="text-slate-400 text-[10px]">前置受阻卡片</div>
              <div className={`font-bold text-sm mt-0.5 ${stats.metrics.blockedCardsCount > 0 ? 'text-amber-600' : 'text-slate-600'}`}>
                {stats.metrics.blockedCardsCount} 张
              </div>
            </div>
          </div>
        </div>
      )}

      {sprints.map(s => {
        const stat = sprintStatsMap.get(s.id);
        const progress = stat ? Math.round(stat.progress * 100) : 0;
        return (
          <div
            key={s.id}
            className={`border rounded-lg p-2 ${
              selectedSprintId === s.id ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <button onClick={() => onSprintSelect?.(s.id)} className="flex-1 text-left">
                <div className="text-xs font-medium text-slate-900 truncate">
                  {s.title || '未命名'}
                </div>
              </button>
              <StatusBadge status={s.status} />
            </div>
            {(s.start_date || s.end_date) && (
              <div className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
                <Calendar className="w-3 h-3" />
                <span>{s.start_date ?? '?'} → {s.end_date ?? '?'}</span>
              </div>
            )}
            {stat && (
              <>
                <div className="mt-1.5 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div className="h-full bg-emerald-500" style={{ width: `${progress}%` }} />
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                  <span>{progress}% · {stat.done}/{stat.total}</span>
                  {stat.remaining_days !== null && (
                    <span className={stat.remaining_days <= 2 ? 'text-rose-600 font-semibold' : ''}>
                      剩 {stat.remaining_days} 天
                    </span>
                  )}
                </div>
              </>
            )}
            <div className="mt-2 flex gap-2">
              {s.status === 'planned' && (
                <button
                  onClick={() => handleActivate(s.id)}
                  className="text-[10px] text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5"
                >
                  <Play className="w-3 h-3" /> 激活
                </button>
              )}
              {s.status === 'active' && (
                <button
                  onClick={() => handleComplete(s.id)}
                  className="text-[10px] text-emerald-600 hover:text-emerald-800 flex items-center gap-0.5"
                >
                  <CheckCircle2 className="w-3 h-3" /> 完成
                </button>
              )}
            </div>
          </div>
        );
      })}
    </aside>
  );
}

function StatusBadge({ status }: { status: SprintStatus }) {
  const map = {
    planned:   { bg: 'bg-slate-100 text-slate-600',   label: '计划' },
    active:    { bg: 'bg-indigo-100 text-indigo-700',  label: '进行中' },
    completed: { bg: 'bg-emerald-100 text-emerald-700', label: '已完成' },
  } as const;
  const s = map[status];
  return <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded-full ${s.bg}`}>{s.label}</span>;
}
