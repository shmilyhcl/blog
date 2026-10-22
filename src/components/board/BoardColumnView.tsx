import React, { useState } from 'react';
import { Plus, SearchX, Archive, Trash2, CheckSquare, Square, X, Layers, ArrowRight } from 'lucide-react';
import BoardCard, { STATUS_ORDER } from './BoardCard';
import type { Card, CardStatus, Sprint } from '../../types';
import { showToast, confirmDialog } from '../feedback';
import { orderSprintsForSelect, sprintOptionLabel } from './sprintHelpers';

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
  onRefresh?: () => void;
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
  onRefresh,
}: Props) {
  const [dragOverCol, setDragOverCol] = useState<CardStatus | null>(null);
  const [selectedCardIds, setSelectedCardIds] = useState<Set<string>>(new Set());

  const handleBulkAction = async (action: 'move_status' | 'move_sprint' | 'archive' | 'trash' | 'delete', extra?: any) => {
    if (selectedCardIds.size === 0) return;
    const boardId = cards[0]?.board_id;
    if (!boardId) return;

    if (action === 'delete') {
      const ok = await confirmDialog({
        title: '批量永久删除卡片？',
        message: `确定要彻底删除已选中的 ${selectedCardIds.size} 张卡片吗？此操作无法撤销。`,
        danger: true,
        confirmText: '永久删除',
      });
      if (!ok) return;
    }

    try {
      const res = await fetch(`/api/boards/${boardId}/cards/bulk-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardIds: Array.from(selectedCardIds),
          action,
          ...extra,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || '批量操作失败');
      }
      const d = await res.json();
      showToast(`批量操作成功 (已更新 ${d.affected} 张卡片)`, 'success');
      setSelectedCardIds(new Set());
      onRefresh?.();
    } catch (err: any) {
      showToast(`批量操作失败: ${err.message}`, 'error');
    }
  };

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
                {colCards.map(card => {
                  const isSelected = selectedCardIds.has(card.id);
                  return (
                    <div
                      key={card.id}
                      draggable
                      onDragStart={(e) => handleDragStart(e, card.id)}
                      className={`relative min-h-[155px] cursor-grab active:cursor-grabbing group/card-wrapper rounded-lg transition-all ${
                        isSelected ? 'ring-2 ring-indigo-500 shadow-md' : ''
                      }`}
                    >
                      {/* Multi-select checkbox */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = new Set(selectedCardIds);
                          if (next.has(card.id)) next.delete(card.id);
                          else next.add(card.id);
                          setSelectedCardIds(next);
                        }}
                        className={`absolute top-2 left-2 z-20 p-0.5 rounded bg-white/90 shadow-2xs border border-slate-300 text-slate-500 hover:text-indigo-600 transition-opacity cursor-pointer ${
                          selectedCardIds.size > 0 || isSelected
                            ? 'opacity-100 text-indigo-600'
                            : 'opacity-0 group-hover/card-wrapper:opacity-80'
                        }`}
                        title={isSelected ? '取消勾选' : '勾选此卡片参与批量操作'}
                      >
                        {isSelected ? <CheckSquare className="w-3.5 h-3.5 text-indigo-600" /> : <Square className="w-3.5 h-3.5" />}
                      </button>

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
                  );
                })}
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

      {/* Floating Bulk Action Bar */}
      {selectedCardIds.size > 0 && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 bg-slate-900/95 text-white px-4 py-2.5 rounded-xl shadow-2xl border border-slate-700 flex items-center gap-3 backdrop-blur-md text-xs select-none animate-in fade-in slide-in-from-bottom-3 duration-200">
          <div className="flex items-center gap-1.5 font-semibold text-indigo-300 pr-2 border-r border-slate-700">
            <CheckSquare className="w-4 h-4" />
            <span>已选 {selectedCardIds.size} 项</span>
          </div>

          {/* Move status */}
          <div className="flex items-center gap-1">
            <span className="text-slate-400 text-[11px]">移至:</span>
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) handleBulkAction('move_status', { status: e.target.value });
              }}
              className="bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 outline-none cursor-pointer"
            >
              <option value="">状态…</option>
              {STATUS_ORDER.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          {/* Move sprint */}
          {sprints && sprints.length > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-slate-400 text-[11px]">迭代:</span>
              <select
                value=""
                onChange={(e) => {
                  const val = e.target.value;
                  if (val) handleBulkAction('move_sprint', { sprintId: val === 'backlog' ? null : val });
                }}
                className="bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 outline-none cursor-pointer"
              >
                <option value="">分配迭代…</option>
                <option value="backlog">移出迭代 (Backlog)</option>
                {orderSprintsForSelect(sprints).map(s => (
                  <option key={s.id} value={s.id}>{sprintOptionLabel(s)}</option>
                ))}
              </select>
            </div>
          )}

          {/* Archive */}
          <button
            type="button"
            onClick={() => handleBulkAction('archive')}
            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200 font-medium flex items-center gap-1 transition-colors cursor-pointer"
            title="批量移入归档区"
          >
            <Archive className="w-3.5 h-3.5 text-slate-400" />
            <span>归档</span>
          </button>

          {/* Trash */}
          <button
            type="button"
            onClick={() => handleBulkAction('trash')}
            className="px-2.5 py-1 bg-slate-800 hover:bg-rose-900/60 border border-slate-700 hover:border-rose-700 rounded text-rose-300 font-medium flex items-center gap-1 transition-colors cursor-pointer"
            title="批量移入回收站"
          >
            <Trash2 className="w-3.5 h-3.5 text-rose-400" />
            <span>移入回收站</span>
          </button>

          {/* Cancel */}
          <button
            type="button"
            onClick={() => setSelectedCardIds(new Set())}
            className="p-1 text-slate-400 hover:text-white rounded hover:bg-slate-800 transition-colors ml-1 cursor-pointer"
            title="取消选择"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
