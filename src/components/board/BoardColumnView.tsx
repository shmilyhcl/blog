import React, { useState } from 'react';
import { Plus, SearchX } from 'lucide-react';
import BoardCard, { STATUS_ORDER } from './BoardCard';
import type { Card, CardStatus, Sprint } from '../../types';

interface Props {
  cards: Card[];
  onEditCard: (card: Card, opts?: { openLogs?: boolean }) => void;
  onDeleteCard: (id: string) => Promise<void> | void;
  onStatusChange: (card: Card, status: CardStatus) => void;
  onInlineSave?: (id: string, patch: Partial<Card>) => Promise<void> | void;
  onDispatch?: (card: Card) => Promise<void> | void;
  sprints?: Sprint[];
  onSprintChange?: (card: Card, sprintId: string | null) => void;
  onAddCardToStatus?: (status: CardStatus) => void;
  isFiltered?: boolean;
  onClearFilter?: () => void;
  onAddClick?: () => void;
}

const COLUMN_CONFIG: Record<CardStatus, { label: string; bg: string; border: string; headerBg: string; text: string; dot: string }> = {
  backlog: {
    label: 'Backlog 待规划',
    bg: 'bg-slate-50/70',
    border: 'border-slate-200',
    headerBg: 'bg-slate-100',
    text: 'text-slate-700',
    dot: 'bg-slate-400',
  },
  todo: {
    label: 'Todo 待办',
    bg: 'bg-blue-50/40',
    border: 'border-blue-200/80',
    headerBg: 'bg-blue-50',
    text: 'text-blue-800',
    dot: 'bg-blue-500',
  },
  in_progress: {
    label: 'In Progress 进行中',
    bg: 'bg-amber-50/40',
    border: 'border-amber-200/80',
    headerBg: 'bg-amber-50',
    text: 'text-amber-800',
    dot: 'bg-amber-500',
  },
  review: {
    label: 'Review 验收中',
    bg: 'bg-purple-50/40',
    border: 'border-purple-200/80',
    headerBg: 'bg-purple-50',
    text: 'text-purple-800',
    dot: 'bg-purple-500',
  },
  done: {
    label: 'Done 已完成',
    bg: 'bg-emerald-50/40',
    border: 'border-emerald-200/80',
    headerBg: 'bg-emerald-50',
    text: 'text-emerald-800',
    dot: 'bg-emerald-500',
  },
};

export default function BoardColumnView({
  cards,
  onEditCard,
  onDeleteCard,
  onStatusChange,
  onInlineSave,
  onDispatch,
  sprints,
  onSprintChange,
  onAddCardToStatus,
  isFiltered,
  onClearFilter,
  onAddClick,
}: Props) {
  const [dragOverCol, setDragOverCol] = useState<CardStatus | null>(null);

  if (cards.length === 0) {
    if (isFiltered) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-slate-400 text-sm gap-3">
          <SearchX className="w-10 h-10 text-slate-300" />
          <span>没有匹配的卡片，试试调整筛选条件</span>
          {onClearFilter && (
            <button
              onClick={onClearFilter}
              className="text-xs text-indigo-600 hover:text-indigo-800 border border-indigo-200 hover:border-indigo-300 bg-indigo-50 rounded px-3 py-1.5"
            >
              清除筛选
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-slate-400 text-sm gap-3">
        <span>还没有卡片。点「数据源」导入外部待办，或用「新卡片」直接建（n）</span>
        {onAddClick && (
          <button
            onClick={onAddClick}
            className="flex items-center gap-1 text-sm bg-indigo-600 text-white rounded px-3 py-1.5 hover:bg-indigo-700"
          >
            <Plus className="w-3.5 h-3.5" /> 新卡片
          </button>
        )}
      </div>
    );
  }

  const handleDragStart = (e: React.DragEvent, cardId: string) => {
    e.dataTransfer.setData('text/plain', cardId);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent, status: CardStatus) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverCol !== status) {
      setDragOverCol(status);
    }
  };

  const handleDragLeave = (_e: React.DragEvent, status: CardStatus) => {
    if (dragOverCol === status) {
      setDragOverCol(null);
    }
  };

  const handleDrop = (e: React.DragEvent, targetStatus: CardStatus) => {
    e.preventDefault();
    setDragOverCol(null);
    const cardId = e.dataTransfer.getData('text/plain');
    if (!cardId) return;
    const card = cards.find(c => c.id === cardId);
    if (card && card.status !== targetStatus) {
      onStatusChange(card, targetStatus);
    }
  };

  return (
    <div className="flex-1 overflow-x-auto p-3">
      <div className="flex gap-3 min-w-[1100px] h-[calc(100vh-175px)]">
        {STATUS_ORDER.map(status => {
          const colCards = cards.filter(c => c.status === status);
          const colCfg = COLUMN_CONFIG[status];
          const isOver = dragOverCol === status;

          return (
            <div
              key={status}
              onDragOver={(e) => handleDragOver(e, status)}
              onDragLeave={(e) => handleDragLeave(e, status)}
              onDrop={(e) => handleDrop(e, status)}
              className={`flex-1 flex flex-col rounded-xl border transition-colors min-w-[220px] max-w-[320px] ${colCfg.bg} ${
                isOver ? 'border-indigo-400 ring-2 ring-indigo-200' : colCfg.border
              }`}
            >
              {/* Column Header */}
              <div className={`flex items-center justify-between px-3 py-2 rounded-t-xl border-b ${colCfg.border} ${colCfg.headerBg}`}>
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${colCfg.dot}`} />
                  <span className={`text-xs font-bold ${colCfg.text}`}>{colCfg.label}</span>
                  <span className="text-[11px] font-mono bg-white/80 px-1.5 py-0.2 rounded-full text-slate-500 border border-slate-200">
                    {colCards.length}
                  </span>
                </div>
                {onAddCardToStatus && (
                  <button
                    onClick={() => onAddCardToStatus(status)}
                    className="p-1 hover:bg-white/80 rounded text-slate-500 hover:text-slate-800 transition-colors"
                    title={`在 ${colCfg.label} 中新增卡片`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Cards List / Drop Zone */}
              <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
                {colCards.map(card => (
                  <div
                    key={card.id}
                    draggable
                    onDragStart={(e) => handleDragStart(e, card.id)}
                    className="min-h-[155px] cursor-grab active:cursor-grabbing"
                  >
                    <BoardCard
                      card={card}
                      onEdit={onEditCard}
                      onDelete={onDeleteCard}
                      onStatusChange={onStatusChange}
                      onInlineSave={onInlineSave}
                      onDispatch={onDispatch}
                      sprints={sprints}
                      onSprintChange={onSprintChange}
                    />
                  </div>
                ))}
                {colCards.length === 0 && (
                  <div className="h-28 flex items-center justify-center border-2 border-dashed border-slate-200/80 rounded-lg text-slate-400 text-xs italic">
                    拖拽卡片至此
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
