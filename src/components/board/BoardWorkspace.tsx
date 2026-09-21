import React, { useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { useBoards } from './hooks/useBoards';
import { useCards } from './hooks/useCards';
import { useSprints } from './hooks/useSprints';
import { useBoardStats } from './hooks/useBoardStats';
import BoardTabs from './BoardTabs';
import BoardToolbar, { EMPTY_FILTER, type Filter } from './BoardToolbar';
import BoardCanvas from './BoardCanvas';
import SprintSidebar from './SprintSidebar';
import SprintTimeline from './SprintTimeline';
import CardDetailModal from './CardDetailModal';
import BoardChatDrawer from './BoardChatDrawer';
import type { BoardAgentType, Card } from '../../types';

export default function BoardWorkspace() {
  const { boards, activeBoard, activeBoardId, setActiveBoardId,
          createBoard, updateBoard, deleteBoard, loading } = useBoards();
  const { cards, createCard, updateCard, deleteCard, saveLayout } = useCards(activeBoardId);
  const { sprints } = useSprints(activeBoardId);
  const { stats } = useBoardStats(activeBoardId);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  const [selectedSprintId, setSelectedSprintId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [showSidebar, setShowSidebar] = useState(true);
  const [showTimeline, setShowTimeline] = useState(false);
  const newCardInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const newCardButtonRef = useRef<HTMLButtonElement | null>(null);

  const handleLayoutChange = useCallback((items: Array<{ id: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }>) => {
    saveLayout(items);
  }, [saveLayout]);

  const handleAddCard = useCallback(async (title: string) => {
    await createCard({ title, sprint_id: selectedSprintId ?? undefined });
  }, [createCard, selectedSprintId]);

  const handleCreateBoard = useCallback(async (input: { title: string; agent_type: BoardAgentType }) => {
    await createBoard(input);
  }, [createBoard]);

  const handleDeleteBoard = useCallback(async (id: string) => {
    await deleteBoard(id);
  }, [deleteBoard]);

  const handleRenameBoard = useCallback(async (title: string) => {
    if (!activeBoard) return;
    await updateBoard(activeBoard.id, { title });
  }, [activeBoard, updateBoard]);

  const handleChangeAgent = useCallback(async (agent_type: BoardAgentType) => {
    if (!activeBoard) return;
    await updateBoard(activeBoard.id, { agent_type });
  }, [activeBoard, updateBoard]);

  // When the active board changes, clear filters
  useEffect(() => {
    setSelectedSprintId(null);
    setFilter(EMPTY_FILTER);
  }, [activeBoardId]);

  const filteredCards = useMemo(() => {
    const q = filter.query.trim().toLowerCase();
    const tagFilter = filter.tags
      .split(',')
      .map(t => t.trim().toLowerCase())
      .filter(Boolean);
    return cards.filter(c => {
      if (selectedSprintId !== null && c.sprint_id !== selectedSprintId) return false;
      if (q && !c.title.toLowerCase().includes(q)) return false;
      if (filter.status && c.status !== filter.status) return false;
      if (filter.priority !== '' && c.priority !== Number(filter.priority)) return false;
      if (tagFilter.length > 0) {
        const cardTags = (c.tags ?? []).map(t => t.toLowerCase());
        if (!tagFilter.some(t => cardTags.includes(t))) return false;
      }
      return true;
    });
  }, [cards, selectedSprintId, filter]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target?.getAttribute('contenteditable') === 'true');
      if (isInput) return;

      if (editingCard) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setEditingCard(null);
        }
        return;
      }

      if (e.key === 'n') {
        e.preventDefault();
        if (newCardInputRef.current) {
          newCardInputRef.current.focus();
        } else {
          newCardButtonRef.current?.click();
        }
      } else if (e.key === 's') {
        e.preventDefault();
        setShowSidebar(v => !v);
      } else if (e.key === 't') {
        e.preventDefault();
        setShowTimeline(v => !v);
      } else if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '?' ) {
        // no-op: placeholder for future help
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editingCard]);

  if (loading) {
    return <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">加载中…</div>;
  }

  if (!activeBoard) {
    return (
      <div className="flex-1 flex flex-col">
        <BoardTabs
          boards={boards}
          activeBoardId={activeBoardId}
          onSelect={setActiveBoardId}
          onCreate={handleCreateBoard}
          onDelete={handleDeleteBoard}
        />
        <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
          还没有项目，点击上方「+ 新项目」开始
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <BoardTabs
        boards={boards}
        activeBoardId={activeBoardId}
        onSelect={setActiveBoardId}
        onCreate={handleCreateBoard}
        onDelete={handleDeleteBoard}
      />
      <BoardToolbar
        board={activeBoard}
        onAddCard={handleAddCard}
        onRenameBoard={handleRenameBoard}
        onChangeAgent={handleChangeAgent}
        filter={filter}
        onFilterChange={setFilter}
        newCardInputRef={newCardInputRef}
        searchInputRef={searchInputRef}
      />
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="flex-1 overflow-auto bg-slate-50 p-3 min-h-0">
            <BoardCanvas
              cards={filteredCards}
              onLayoutChange={handleLayoutChange}
              onEditCard={setEditingCard}
              onDeleteCard={deleteCard}
            />
          </div>
          {showTimeline && (
            <SprintTimeline sprints={sprints} stats={stats} />
          )}
        </div>
        {showSidebar && (
          <SprintSidebar
            boardId={activeBoard.id}
            onSprintSelect={setSelectedSprintId}
            selectedSprintId={selectedSprintId}
          />
        )}
      </div>
      {editingCard && activeBoard && (
        <CardDetailModal
          card={editingCard}
          board={activeBoard}
          sprints={sprints}
          onClose={() => setEditingCard(null)}
          onSave={async (patch) => {
            await updateCard(editingCard.id, patch);
            setEditingCard(null);
          }}
          onDelete={async (id) => {
            await deleteCard(id);
          }}
        />
      )}
      <BoardChatDrawer boardId={activeBoard?.id ?? null} />
    </div>
  );
}
