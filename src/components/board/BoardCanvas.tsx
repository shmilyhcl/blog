import React, { useMemo } from 'react';
import { SearchX, Plus } from 'lucide-react';
import { ResponsiveGridLayout, useContainerWidth, verticalCompactor } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import BoardCard from './BoardCard';
import type { Card, CardStatus, Sprint } from '../../types';

interface LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  cards: Card[];
  onLayoutChange: (items: Array<{ id: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }>) => void;
  onEditCard: (card: Card, opts?: { openLogs?: boolean }) => void;
  onDeleteCard: (id: string) => Promise<void> | void;
  onStatusChange?: (card: Card, status: CardStatus) => void;
  onInlineSave?: (id: string, patch: Partial<Card>) => Promise<void> | void;
  onDispatch?: (card: Card) => Promise<void> | void;
  /** Board sprints — enables the quick sprint dropdown on cards. */
  sprints?: Sprint[];
  onSprintChange?: (card: Card, sprintId: string | null) => void;
  /** 筛选条件生效中：空结果应提示“无匹配”而不是“没有卡片” */
  isFiltered?: boolean;
  onClearFilter?: () => void;
  onAddClick?: () => void;
}

export default function BoardCanvas({ cards, onLayoutChange, onEditCard, onDeleteCard, onStatusChange, onInlineSave, onDispatch, sprints, onSprintChange, isFiltered, onClearFilter, onAddClick }: Props) {
  const { width, containerRef, mounted } = useContainerWidth();

  const layout: LayoutItem[] = useMemo(() => cards.map(c => ({
    i: c.id,
    x: c.grid_x,
    y: c.grid_y,
    w: c.grid_w,
    h: c.grid_h,
  })), [cards]);

  const cardMap = useMemo(() => {
    const m = new Map<string, Card>();
    cards.forEach(c => m.set(c.id, c));
    return m;
  }, [cards]);

  const handleLayoutChange = (newLayout: readonly LayoutItem[]) => {
    // Only fire on user-initiated change — filter out no-op callbacks
    const items = newLayout.map(l => {
      const c = cardMap.get(l.i);
      if (!c) return null;
      // Only submit if something actually changed
      if (c.grid_x === l.x && c.grid_y === l.y && c.grid_w === l.w && c.grid_h === l.h) return null;
      return { id: l.i, grid_x: l.x, grid_y: l.y, grid_w: l.w, grid_h: l.h };
    }).filter(Boolean) as Array<{ id: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }>;
    if (items.length > 0) onLayoutChange(items);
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

  return (
    <div ref={containerRef} className="board-canvas flex-1">
      {mounted && (
        <ResponsiveGridLayout
          className="board-canvas-grid"
          width={width}
          layouts={{ lg: layout }}
          breakpoints={{ lg: 1200, md: 996, sm: 768, xs: 480, xxs: 0 }}
          cols={{ lg: 12, md: 10, sm: 6, xs: 4, xxs: 2 }}
          rowHeight={80}
          dragConfig={{ enabled: true, handle: '.card-drag-handle', bounded: false, threshold: 3 }}
          resizeConfig={{ enabled: true, handles: ['se'] }}
          compactor={verticalCompactor}
          margin={[12, 12]}
          onLayoutChange={handleLayoutChange}
        >
          {cards.map(card => (
            <div key={card.id}>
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
        </ResponsiveGridLayout>
      )}
    </div>
  );
}
