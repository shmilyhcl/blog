import { Loader2, CheckCircle2, XCircle } from 'lucide-react';

export default function AgentStatusChip({
  status, runId,
}: {
  status: 'idle' | 'running' | 'completed' | 'failed';
  runId?: string | null;
}) {
  if (status === 'idle') return null;
  const map = {
    running:   { Icon: Loader2,      className: 'bg-blue-100 text-blue-700',      label: '执行中', spin: true },
    completed: { Icon: CheckCircle2, className: 'bg-emerald-100 text-emerald-700', label: '已完成', spin: false },
    failed:    { Icon: XCircle,      className: 'bg-rose-100 text-rose-700',      label: '失败',   spin: false },
  } as const;
  const s = map[status];
  const { Icon, className, label, spin } = s;
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${className}`}>
      <Icon className={`w-3 h-3 ${spin ? 'animate-spin' : ''}`} />
      {label}
      {runId && status !== 'running' && (
        <a
          href={`#/console`}
          className="underline ml-0.5"
          onClick={e => e.stopPropagation()}
        >
          日志
        </a>
      )}
    </span>
  );
}
