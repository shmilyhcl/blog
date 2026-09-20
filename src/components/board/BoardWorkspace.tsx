import React, { useCallback, useState, useMemo } from 'react';
import { useBoards } from './hooks/useBoards';
import { useCards } from './hooks/useCards';
import { useSprints } from './hooks/useSprints';
import BoardTabs from './BoardTabs';
import BoardToolbar from './BoardToolbar';
import BoardCanvas from './BoardCanvas';
import SprintSidebar from './SprintSidebar';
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
      {editingCard && (
        <CardEditModal
          card={editingCard}
          sprints={sprints}
          onClose={() => setEditingCard(null)}
          onSave={async (patch) => {
            await updateCard(editingCard.id, patch);
            setEditingCard(null);
          }}
        />
      )}
    </div>
  );
}

function CardEditModal({ card, sprints, onClose, onSave }: {
  card: Card;
  sprints: Array<{ id: string; title: string | null }>;
  onClose: () => void;
  onSave: (patch: Partial<Card>) => Promise<void>;
}) {
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description || '');
  const [status, setStatus] = useState(card.status);
  const [priority, setPriority] = useState(card.priority);
  const [tagsText, setTagsText] = useState(card.tags.join(', '));
  const [sprintId, setSprintId] = useState(card.sprint_id || '');

  const handleSave = async () => {
    await onSave({
      title,
      description,
      status,
      priority,
      sprint_id: sprintId || null,
      tags: tagsText.split(',').map(t => t.trim()).filter(Boolean),
    });
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-xl w-[520px] max-h-[80vh] overflow-auto" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-semibold text-slate-900">编辑卡片</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-sm">✕</button>
        </div>
        <div className="p-4 flex flex-col gap-3">
          <div>
            <label className="text-xs text-slate-500">标题</label>
            <input value={title} onChange={e => setTitle(e.target.value)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full" />
          </div>
          <div>
            <label className="text-xs text-slate-500">描述（Markdown）</label>
            <textarea value={description} onChange={e => setDescription(e.target.value)} rows={5} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full font-mono" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">状态</label>
              <select value={status} onChange={e => setStatus(e.target.value as any)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full">
                <option value="backlog">backlog</option>
                <option value="todo">todo</option>
                <option value="in_progress">in_progress</option>
                <option value="review">review</option>
                <option value="done">done</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500">优先级（0-4）</label>
              <input type="number" min={0} max={4} value={priority} onChange={e => setPriority(Number(e.target.value))} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full" />
            </div>
          </div>
          <div>
            <label className="text-xs text-slate-500">Sprint</label>
            <select value={sprintId} onChange={e => setSprintId(e.target.value)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full">
              <option value="">Backlog（无 Sprint）</option>
              {sprints.map(s => (
                <option key={s.id} value={s.id}>{s.title || '未命名'}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-slate-500">标签（逗号分隔）</label>
            <input value={tagsText} onChange={e => setTagsText(e.target.value)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full" />
          </div>
        </div>
        <div className="px-4 py-3 border-t border-slate-200 flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded">取消</button>
          <button onClick={handleSave} className="px-3 py-1.5 text-sm bg-indigo-600 text-white rounded hover:bg-indigo-700">保存</button>
        </div>
      </div>
    </div>
  );
}
