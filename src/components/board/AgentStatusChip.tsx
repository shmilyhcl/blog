import { Loader2, CheckCircle2, XCircle, Clock, PauseCircle } from 'lucide-react';

export default function AgentStatusChip({
  status, runId, onOpenLogs,
}: {
  status: 'idle' | 'running' | 'completed' | 'failed' | 'queued' | 'interrupted';
  runId?: string | null;
  /** Open this card's run logs (detail modal, auto-expanded). Renders the 日志
   *  affordance; without it no link is shown — the old #/console link pointed
   *  at the system console, which has no run logs at all. */
  onOpenLogs?: () => void;
}) {
  if (status === 'idle') return null;
  const map = {
    queued:      { Icon: Clock,        className: 'bg-amber-100 text-amber-700',    label: '排队中', spin: false },
    running:     { Icon: Loader2,      className: 'bg-blue-100 text-blue-700',      label: '执行中', spin: true },
    completed:   { Icon: CheckCircle2, className: 'bg-emerald-100 text-emerald-700', label: '已完成', spin: false },
    failed:      { Icon: XCircle,      className: 'bg-rose-100 text-rose-700',       label: '失败',   spin: false },
    interrupted: { Icon: PauseCircle,  className: 'bg-orange-100 text-orange-700',  label: '已中断', spin: false },
  } as const;
  const s = map[status];
  const { Icon, className, label, spin } = s;
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${className}`}>
      <Icon className={`w-3 h-3 ${spin ? 'animate-spin' : ''}`} />
      {label}
      {runId && status !== 'running' && onOpenLogs && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onOpenLogs(); }}
          className="underline ml-0.5"
          title="查看本卡片的运行日志"
        >
          日志
        </button>
      )}
    </span>
  );
}
