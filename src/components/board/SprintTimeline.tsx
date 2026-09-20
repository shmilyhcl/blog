import { useMemo } from 'react';
import type { Sprint, BoardStats } from '../../types';

interface Props {
  sprints: Sprint[];
  stats: BoardStats | null;
}

const MS_PER_DAY = 86400000;

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const STATUS_COLORS: Record<string, { fill: string; text: string }> = {
  planned:   { fill: '#cbd5e1', text: '#334155' },
  active:    { fill: '#6366f1', text: '#312e81' },
  completed: { fill: '#10b981', text: '#065f46' },
};

export default function SprintTimeline({ sprints, stats }: Props) {
  const layout = useMemo(() => {
    if (sprints.length === 0) return null;

    const dates: string[] = [];
    for (const s of sprints) {
      if (s.start_date) dates.push(s.start_date);
      if (s.end_date) dates.push(s.end_date);
    }
    if (dates.length === 0) return null;

    const minIso = dates.reduce((a, b) => (a < b ? a : b));
    const maxIso = dates.reduce((a, b) => (a > b ? a : b));
    const minDate = new Date(minIso + 'T00:00:00');
    const maxDate = new Date(maxIso + 'T00:00:00');

    const start = new Date(minDate.getTime() - 2 * MS_PER_DAY);
    const end = new Date(maxDate.getTime() + 2 * MS_PER_DAY);
    const totalDays = Math.ceil((end.getTime() - start.getTime()) / MS_PER_DAY) + 1;

    const ROW_H = 32;
    const HEADER_H = 22;
    const LABEL_W = 120;
    const dayW = Math.max(16, Math.min(36, 720 / totalDays));
    const chartW = totalDays * dayW;
    const svgW = LABEL_W + chartW + 40;
    const svgH = HEADER_H + sprints.length * ROW_H + 8;

    const dayOffset = (iso: string) =>
      Math.round((new Date(iso + 'T00:00:00').getTime() - start.getTime()) / MS_PER_DAY);

    const todayOffset = dayOffset(ymd(new Date()));
    const todayVisible = todayOffset >= 0 && todayOffset <= totalDays;

    const monthTicks: Array<{ x: number; label: string }> = [];
    const cursor = new Date(start);
    cursor.setDate(1);
    if (cursor.getTime() < start.getTime()) cursor.setMonth(cursor.getMonth() + 1);
    while (cursor.getTime() <= end.getTime()) {
      const d = new Date(cursor);
      const off = Math.round((d.getTime() - start.getTime()) / MS_PER_DAY);
      monthTicks.push({
        x: LABEL_W + off * dayW,
        label: `${d.getMonth() + 1}月`,
      });
      cursor.setMonth(cursor.getMonth() + 1);
    }

    const rows = sprints.map(s => {
      const sDay = s.start_date ? dayOffset(s.start_date) : 0;
      const eDay = s.end_date ? dayOffset(s.end_date) : totalDays - 1;
      const x = LABEL_W + sDay * dayW;
      const w = Math.max(dayW, (eDay - sDay + 1) * dayW);
      const color = STATUS_COLORS[s.status] ?? STATUS_COLORS.planned;
      const stat = stats?.sprints.find(st => st.id === s.id);
      const progress = stat ? stat.progress : 0;
      return { sprint: s, x, w, color, progress };
    });

    return { svgW, svgH, HEADER_H, LABEL_W, ROW_H, chartW, monthTicks, rows, todayOffset, todayVisible, totalDays, dayW };
  }, [sprints, stats]);

  if (!layout) {
    return (
      <div className="text-xs text-slate-500 p-3 border-t border-slate-200 bg-white">
        暂无带日期的 Sprint
      </div>
    );
  }

  const { svgW, svgH, HEADER_H, LABEL_W, ROW_H, chartW, monthTicks, rows, todayOffset, todayVisible, dayW } = layout;

  return (
    <div className="border-t border-slate-200 bg-white p-3 overflow-x-auto">
      <h3 className="text-xs font-semibold text-slate-700 mb-2">Sprint 时间线</h3>
      <svg width={svgW} height={svgH} className="block select-none">
        {monthTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={t.x} y1={HEADER_H - 4}
              x2={t.x} y2={HEADER_H + rows.length * ROW_H}
              stroke="#e2e8f0" strokeWidth={1}
            />
            <text x={t.x + 3} y={HEADER_H - 8} fontSize="10" fill="#64748b">{t.label}</text>
          </g>
        ))}

        <line
          x1={LABEL_W} y1={HEADER_H - 4}
          x2={LABEL_W} y2={HEADER_H + rows.length * ROW_H}
          stroke="#cbd5e1" strokeWidth={1}
        />

        {rows.map((r, idx) => {
          const y = HEADER_H + idx * ROW_H;
          return (
            <g key={r.sprint.id}>
              <text x={4} y={y + ROW_H / 2 + 4} fontSize="11" fill={r.color.text}>
                {r.sprint.title?.slice(0, 14) ?? '未命名'}
              </text>
              <rect
                x={r.x} y={y + 6} width={r.w} height={ROW_H - 12}
                fill={r.color.fill} opacity={0.25} rx={3}
              />
              <rect
                x={r.x} y={y + 6}
                width={Math.max(2, r.w * Math.min(1, Math.max(0, r.progress)))}
                height={ROW_H - 12}
                fill={r.color.fill} rx={3}
              />
              <text
                x={r.x + r.w + 4} y={y + ROW_H / 2 + 4}
                fontSize="10" fill="#64748b"
              >
                {Math.round(r.progress * 100)}%
              </text>
            </g>
          );
        })}

        {todayVisible && (
          <g>
            <line
              x1={LABEL_W + todayOffset * dayW + dayW / 2}
              y1={HEADER_H - 2}
              x2={LABEL_W + todayOffset * dayW + dayW / 2}
              y2={HEADER_H + rows.length * ROW_H}
              stroke="#ef4444" strokeWidth={1.5} strokeDasharray="3,2"
            />
            <text
              x={LABEL_W + todayOffset * dayW + dayW / 2 + 3}
              y={HEADER_H - 8}
              fontSize="10" fill="#ef4444"
            >
              今天
            </text>
          </g>
        )}

        <line
          x1={LABEL_W} y1={HEADER_H - 4}
          x2={LABEL_W + chartW} y2={HEADER_H - 4}
          stroke="#cbd5e1" strokeWidth={1}
        />
      </svg>
    </div>
  );
}
