import React from 'react';
import { Pencil, Trash2, GripHorizontal } from 'lucide-react';
import type { Card } from '../../types';
import AgentStatusChip from './AgentStatusChip';

interface Props {
  card: Card;
  onEdit: (card: Card) => void;
  onDelete: (id: string) => void;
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

export default function BoardCard({ card, onEdit, onDelete }: Props) {
  return (
    <div className={`h-full bg-white rounded-lg shadow-sm hover:shadow-md transition-shadow border border-slate-200 border-l-4 ${PRIORITY_COLORS[card.priority] || 'border-l-slate-200'} flex flex-col overflow-hidden`}>
      {/* Drag Handle */}
      <div className="card-drag-handle flex items-center justify-between px-2 py-1 bg-slate-50 border-b border-slate-100 cursor-move">
        <GripHorizontal className="w-3.5 h-3.5 text-slate-400" />
        <div className="flex items-center gap-1">
          <AgentStatusChip status={card.agent_status} runId={card.agent_run_id} />
          <button
            onClick={(e) => { e.stopPropagation(); onEdit(card); }}
            className="p-1 hover:bg-slate-200 rounded text-slate-500 hover:text-slate-800"
            title="编辑"
          >
            <Pencil className="w-3 h-3" />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(card.id); }}
            className="p-1 hover:bg-red-100 rounded text-slate-500 hover:text-red-600"
            title="删除"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 px-2.5 py-2 flex flex-col gap-1.5 min-w-0" onDoubleClick={() => onEdit(card)}>
        <div className="flex items-start justify-between gap-1">
          <h3 className="text-sm font-medium text-slate-900 line-clamp-2 flex-1">{card.title}</h3>
        </div>
        {card.description && (
          <p className="text-xs text-slate-500 line-clamp-2">{card.description}</p>
        )}
        <div className="mt-auto flex items-center gap-1 flex-wrap">
          <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${STATUS_STYLES[card.status]}`}>
            {card.status.replace('_', ' ')}
          </span>
          {card.sprint_id && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
              Sprint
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
