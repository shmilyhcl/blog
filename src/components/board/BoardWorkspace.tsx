import React, { useCallback, useState, useMemo } from 'react';
import { useBoards } from './hooks/useBoards';
import { useCards } from './hooks/useCards';
import { useSprints } from './hooks/useSprints';
import BoardTabs from './BoardTabs';
import BoardToolbar from './BoardToolbar';
import BoardCanvas from './BoardCanvas';
import SprintSidebar from './SprintSidebar';
import CardDetailModal from './CardDetailModal';
import type { BoardAgentType, Card } from '../../types';

export default function BoardWorkspace() {
  const { boards, activeBoard, activeBoardId, setActiveBoardId,
          createBoard, updateBoard, deleteBoard, loading } = useBoards();
  const { cards, createCard, updateCard, deleteCard, saveLayout } = useCards(activeBoardId);
  const { sprints } = useSprints(activeBoardId);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  const [selectedSprintId, setSelectedSprintId] = useState<string | null>(null);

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

  // When the active board changes, clear sprint filter
  React.useEffect(() => {
    setSelectedSprintId(null);
  }, [activeBoardId]);

  const filteredCards = useMemo(() => {
    if (selectedSprintId === null) return cards;
    return cards.filter(c => c.sprint_id === selectedSprintId);
  }, [cards, selectedSprintId]);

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
      />
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 overflow-auto bg-slate-50 p-3 min-w-0">
          <BoardCanvas
            cards={filteredCards}
            onLayoutChange={handleLayoutChange}
            onEditCard={setEditingCard}
            onDeleteCard={deleteCard}
          />
        </div>
        <SprintSidebar
          boardId={activeBoard.id}
          onSprintSelect={setSelectedSprintId}
          selectedSprintId={selectedSprintId}
        />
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
    </div>
  );
}
