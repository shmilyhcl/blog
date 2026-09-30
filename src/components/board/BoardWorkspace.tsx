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
import SourcesModal from './SourcesModal';
import ShortcutsHelp from './ShortcutsHelp';
import { showToast } from '../feedback';
import { pickDefaultSprintId } from './sprintHelpers';
import type { BoardAgentType, Card, CardStatus } from '../../types';

export default function BoardWorkspace() {
  const { boards, activeBoard, activeBoardId, setActiveBoardId,
          createBoard, updateBoard, deleteBoard, loading } = useBoards();
  const { cards, createCard, updateCard, deleteCard, saveLayout, refresh } = useCards(activeBoardId);
  // 单一 useSprints 实例：卡片迭代下拉与 SprintSidebar 共享同一份数据，
  // 侧栏建/激活迭代后画布下拉即时同步。
  const { sprints, createSprint, activateSprint, completeSprint } = useSprints(activeBoardId);
  const { stats } = useBoardStats(activeBoardId);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  /** Set when the detail modal was opened via a 日志 affordance — the modal
   *  auto-expands (or live-streams) the run's logs on mount. */
  const [editingOpenLogs, setEditingOpenLogs] = useState(false);
  const [selectedSprintId, setSelectedSprintId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [showSidebar, setShowSidebar] = useState(true);
  const [showTimeline, setShowTimeline] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const newCardInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const newCardButtonRef = useRef<HTMLButtonElement | null>(null);

  const handleEditCard = useCallback((card: Card, opts?: { openLogs?: boolean }) => {
    setEditingCard(card);
    setEditingOpenLogs(!!opts?.openLogs);
  }, []);

  const handleLayoutChange = useCallback((items: Array<{ id: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }>) => {
    saveLayout(items);
  }, [saveLayout]);

  const handleAddCard = useCallback(async (title: string) => {
    try {
      // Sidebar filter selection wins; otherwise the board's enabled (active)
      // sprint; otherwise Backlog.
      await createCard({ title, sprint_id: pickDefaultSprintId(selectedSprintId, sprints) });
      showToast('卡片已创建', 'success');
    } catch (err: any) {
      showToast(`创建卡片失败：${err?.message || err}`, 'error');
    }
  }, [createCard, selectedSprintId, sprints]);

  const handleCardSprint = useCallback(async (card: Card, sprintId: string | null) => {
    if ((card.sprint_id || null) === sprintId) return;
    try {
      await updateCard(card.id, { sprint_id: sprintId });
    } catch (err: any) {
      showToast(`迭代更新失败：${err?.message || err}`, 'error');
    }
  }, [updateCard]);

  const handleCardStatus = useCallback(async (card: Card, status: CardStatus) => {
    if (card.status === status) return;
    try {
      await updateCard(card.id, { status });
    } catch (err: any) {
      showToast(`状态更新失败：${err?.message || err}`, 'error');
    }
  }, [updateCard]);

  // Canvas inline edit (title/description) — silent on success.
  const handleInlineSave = useCallback(async (id: string, patch: Partial<Card>) => {
    await updateCard(id, patch);
  }, [updateCard]);

  // One-click dispatch from the canvas: board-default executor (claude) and
  // the backend's workingDir fallback chain (body → board → sandbox root).
  // Full options (executor picker, decompose, criteria) stay in the detail modal.
  const handleQuickDispatch = useCallback(async (card: Card) => {
    if (!activeBoard) return;
    try {
      const r = await fetch(`/api/boards/${activeBoard.id}/cards/${card.id}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      await refresh();
      showToast(`「${card.title.slice(0, 20)}」已派发给 Agent`, 'success');
    } catch (err: any) {
      showToast(`派发失败：${err?.message || err}`, 'error', 8000);
    }
  }, [activeBoard, refresh]);

  const handleCreateBoard = useCallback(async (input: { title: string; agent_type: BoardAgentType; working_dir?: string }) => {
    try {
      await createBoard(input);
    } catch (err: any) {
      showToast(`创建项目失败：${err?.message || err}`, 'error');
    }
  }, [createBoard]);

  const handleDeleteBoard = useCallback(async (id: string) => {
    try {
      await deleteBoard(id);
      showToast('项目已删除', 'success');
    } catch (err: any) {
      showToast(`删除项目失败：${err?.message || err}`, 'error');
    }
  }, [deleteBoard]);

  const handleRenameBoard = useCallback(async (title: string) => {
    if (!activeBoard) return;
    try {
      await updateBoard(activeBoard.id, { title });
    } catch (err: any) {
      showToast(`重命名失败：${err?.message || err}`, 'error');
    }
  }, [activeBoard, updateBoard]);

  const handleChangeAgent = useCallback(async (agent_type: BoardAgentType) => {
    if (!activeBoard) return;
    try {
      await updateBoard(activeBoard.id, { agent_type });
    } catch (err: any) {
      showToast(`切换 Agent 失败：${err?.message || err}`, 'error');
    }
  }, [activeBoard, updateBoard]);

  const clearAllFilters = useCallback(() => {
    setFilter(EMPTY_FILTER);
    setSelectedSprintId(null);
  }, []);

  // Open the new-card input (or click the toggle button when the input is not mounted)
  const focusNewCard = useCallback(() => {
    if (newCardInputRef.current) {
      newCardInputRef.current.focus();
    } else {
      newCardButtonRef.current?.click();
    }
  }, []);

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

  const isFiltered = selectedSprintId !== null
    || Boolean(filter.query.trim() || filter.status || filter.priority !== '' || filter.tags.trim());

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target?.getAttribute('contenteditable') === 'true');
      if (isInput) return;

      if (showHelp) {
        if (e.key === 'Escape' || e.key === '?') {
          e.preventDefault();
          setShowHelp(false);
        }
        return;
      }

      if (editingCard) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setEditingCard(null);
        }
        return;
      }

      // Don't hijack browser/editor combos like Cmd+R, Cmd+S
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'n') {
        e.preventDefault();
        focusNewCard();
      } else if (e.key === 's') {
        e.preventDefault();
        setShowSidebar(v => !v);
      } else if (e.key === 't') {
        e.preventDefault();
        setShowTimeline(v => !v);
      } else if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '?') {
        e.preventDefault();
        setShowHelp(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editingCard, showHelp, focusNewCard]);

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
          <div className="text-center space-y-1">
            <div>还没有项目，点击上方「+ 新项目」开始（可填工作目录）</div>
            <div className="text-slate-300 text-xs">建议路径：接数据源/建卡片 → AI 拆解 → ⏵ 一键派发 → 验收闭环</div>
          </div>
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
        newCardButtonRef={newCardButtonRef}
        searchInputRef={searchInputRef}
        resultCount={{ shown: filteredCards.length, total: cards.length }}
        onOpenSources={() => setShowSources(true)}
      />
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="flex-1 overflow-auto bg-slate-50 p-3 min-h-0">
            <BoardCanvas
              cards={filteredCards}
              onLayoutChange={handleLayoutChange}
              onEditCard={handleEditCard}
              onDeleteCard={deleteCard}
              onStatusChange={handleCardStatus}
              onInlineSave={handleInlineSave}
              onDispatch={handleQuickDispatch}
              sprints={sprints}
              onSprintChange={handleCardSprint}
              isFiltered={isFiltered}
              onClearFilter={clearAllFilters}
              onAddClick={focusNewCard}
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
            sprints={sprints}
            createSprint={createSprint}
            activateSprint={activateSprint}
            completeSprint={completeSprint}
          />
        )}
      </div>
      {editingCard && activeBoard && (
        <CardDetailModal
          card={editingCard}
          autoOpenLogs={editingOpenLogs}
          board={activeBoard}
          sprints={sprints}
          onClose={() => { setEditingCard(null); setEditingOpenLogs(false); }}
          onSave={async (patch) => {
            // Autosave target — the modal stays open; no explicit save button.
            await updateCard(editingCard.id, patch);
          }}
          onDelete={async (id) => {
            await deleteCard(id);
          }}
          onUpdateBoard={async (patch) => {
            await updateBoard(activeBoard.id, patch);
          }}
        />
      )}
      {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}
      {showSources && activeBoard && (
        <SourcesModal boardId={activeBoard.id} onClose={() => setShowSources(false)} onImported={() => refresh()} />
      )}
      <BoardChatDrawer boardId={activeBoard?.id ?? null} />
    </div>
  );
}
