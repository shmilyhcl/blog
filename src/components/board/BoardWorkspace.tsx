import React, { lazy, Suspense, useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { Cpu, Server, ShieldAlert, Settings2, ArrowUpRight, QrCode } from 'lucide-react';
import { useBoards } from './hooks/useBoards';
import { useCards } from './hooks/useCards';
import { useSprints } from './hooks/useSprints';
import { useBoardStats } from './hooks/useBoardStats';
import BoardTabs from './BoardTabs';
import BoardToolbar, { EMPTY_FILTER, type Filter } from './BoardToolbar';
import BoardCanvas from './BoardCanvas';
import BoardColumnView from './BoardColumnView';
import SprintSidebar from './SprintSidebar';
import SprintTimeline from './SprintTimeline';
import { type DevServerStatus } from './DevServerModal';
import { ROLE_META, type AgentNodeWithQuota } from './fleetMeta';
import BoardActivityBar from './BoardActivityBar';
import ErrorBoundary from '../ErrorBoundary';
import { showToast } from '../feedback';
import { pickDefaultSprintId } from './sprintHelpers';
import type { BoardAgentType, Card, CardStatus } from '../../types';

// Code-split heavy modals & drawers so initial board load stays fast
const CardDetailModal = lazy(() => import('./CardDetailModal'));
const BoardChatDrawer = lazy(() => import('./BoardChatDrawer'));
const SourcesModal = lazy(() => import('./SourcesModal'));
const ShortcutsHelp = lazy(() => import('./ShortcutsHelp'));
const ProjectRepoModal = lazy(() => import('./ProjectRepoModal'));
const DevServerModal = lazy(() => import('./DevServerModal'));
const WebviewPreviewModal = lazy(() => import('./WebviewPreviewModal'));
const ReleaseApprovalModal = lazy(() => import('./ReleaseApprovalModal'));
const TrendingHubModal = lazy(() => import('./TrendingHubModal'));
const ArchiveTrashModal = lazy(() => import('./ArchiveTrashModal'));
const BoardAgentBindingModal = lazy(() => import('./BoardAgentBindingModal'));
const ProjectMemoryModal = lazy(() => import('./ProjectMemoryModal'));

interface Props {
  isImmersive?: boolean;
  onToggleImmersive?: () => void;
}

export default function BoardWorkspace({ isImmersive, onToggleImmersive }: Props = {}) {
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
  const [showRepoModal, setShowRepoModal] = useState(false);
  const [showDevServerModal, setShowDevServerModal] = useState(false);
  const [showWebviewModal, setShowWebviewModal] = useState(false);
  const [showReleaseModal, setShowReleaseModal] = useState(false);
  const [showTrendingModal, setShowTrendingModal] = useState(false);
  const [showArchiveTrash, setShowArchiveTrash] = useState(false);
  const [showAgentFleetModal, setShowAgentFleetModal] = useState(false);
  const [kickoffRunning, setKickoffRunning] = useState(false);
  const [showMemoryModal, setShowMemoryModal] = useState(false);
  const [agentNodes, setAgentNodes] = useState<AgentNodeWithQuota[]>([]);
  const [devServerStatus, setDevServerStatus] = useState<DevServerStatus | null>(null);
  const newCardInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const newCardButtonRef = useRef<HTMLButtonElement | null>(null);
  const [isSyncingSources, setIsSyncingSources] = useState(false);
  const [lastSyncedText, setLastSyncedText] = useState<string | null>(null);
  const [larkListenerStatus, setLarkListenerStatus] = useState<{
    running: boolean;
    ready: boolean;
    eventCount: number;
    error: string | null;
    hint: string | null;
  } | null>(null);

  const [sourcesAlert, setSourcesAlert] = useState<{
    hasError: boolean;
    feishuAuthed: boolean;
    message: string | null;
  }>({ hasError: false, feishuAuthed: true, message: null });

  const loadAgentNodes = useCallback(async () => {
    try {
      const r = await fetch('/api/agent-nodes');
      if (r.ok) {
        const d = await r.json();
        setAgentNodes(d.nodes || []);
      }
    } catch { /* best effort */ }
  }, []);

  const loadLarkStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/sources/lark-listener/status');
      if (r.ok) {
        const d = await r.json();
        setLarkListenerStatus(d);
      }
    } catch { /* best effort */ }
  }, []);

  const checkSourcesHealth = useCallback(async () => {
    if (!activeBoardId) return;
    try {
      const [srcRes, preRes] = await Promise.all([
        fetch(`/api/sources?boardId=${encodeURIComponent(activeBoardId)}`).then(r => r.json()).catch(() => ({ sources: [] })),
        fetch('/api/sources/presets').then(r => r.json()).catch(() => ({ presets: [] })),
      ]);
      const feishuPreset = (preRes.presets || []).find((p: any) => p.id === 'feishu');
      const feishuSource = (srcRes.sources || []).find((s: any) => s.config?.preset === 'feishu' || s.name.includes('飞书'));

      const isAuthed = feishuPreset ? Boolean(feishuPreset.authed) : true;
      const syncError = (srcRes.sources || []).find((s: any) => s.active && s.last_sync_status?.startsWith('error'));

      if (!isAuthed) {
        setSourcesAlert({
          hasError: true,
          feishuAuthed: false,
          message: feishuPreset?.error || '飞书 CLI 用户凭证已过期或未授权',
        });
      } else if (syncError) {
        setSourcesAlert({
          hasError: true,
          feishuAuthed: true,
          message: syncError.last_sync_status?.replace(/^error：/, '') || '数据源同步异常',
        });
      } else {
        setSourcesAlert({ hasError: false, feishuAuthed: true, message: null });
      }
    } catch { /* best effort */ }
  }, [activeBoardId]);

  const loadDevServerStatus = useCallback(async () => {
    if (!activeBoardId) return;
    try {
      const r = await fetch(`/api/boards/${activeBoardId}/dev-server`);
      if (r.ok) {
        const d = await r.json();
        if (d.status) setDevServerStatus(d.status);
      }
    } catch {}
  }, [activeBoardId]);

  useEffect(() => {
    const runAll = () => {
      loadLarkStatus();
      loadDevServerStatus();
      loadAgentNodes();
      checkSourcesHealth();
    };
    runAll();
    const t = setInterval(() => { if (!document.hidden) loadLarkStatus(); }, 15000);
    const dt = setInterval(() => { if (!document.hidden) loadDevServerStatus(); }, 5000);
    const nt = setInterval(() => { if (!document.hidden) loadAgentNodes(); }, 8000);
    const st = setInterval(() => { if (!document.hidden) checkSourcesHealth(); }, 10000);
    const onVisible = () => { if (!document.hidden) runAll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      clearInterval(dt);
      clearInterval(nt);
      clearInterval(st);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadLarkStatus, loadDevServerStatus, loadAgentNodes, checkSourcesHealth]);

  useEffect(() => {
    if (!activeBoardId) return;
    let es: EventSource | null = null;
    try {
      es = new EventSource(`/api/boards/${activeBoardId}/events`);
      es.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.type === 'task_event') {
            showToast('收到飞书任务变动事件，看板已自动同步', 'info');
            void refresh();
            loadLarkStatus();
          } else if (data.type === 'board_synced') {
            const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            setLastSyncedText(timeStr);
            void refresh();
            loadLarkStatus();
          }
        } catch { /* transient */ }
      };
    } catch { /* fallback */ }

    return () => {
      if (es) es.close();
    };
  }, [activeBoardId, refresh, loadLarkStatus]);

  const handleSyncAllSources = useCallback(async () => {
    if (!activeBoard) return;
    setIsSyncingSources(true);
    try {
      const r = await fetch(`/api/boards/${activeBoard.id}/sources/sync-all`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '同步失败');
      if (d.totalSources === 0) {
        showToast('当前项目暂无活跃外部数据源，可点击「数据源」配置飞书等连接器', 'info');
      } else {
        const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setLastSyncedText(timeStr);
        await refresh();
        loadLarkStatus();
        showToast(`已同步 ${d.totalSources} 个数据源：导入 ${d.imported}，更新 ${d.updated}，跳过 ${d.skipped}`, 'success');
      }
    } catch (err: any) {
      showToast(`同步外部任务失败：${err?.message || err}`, 'error');
    } finally {
      setIsSyncingSources(false);
    }
  }, [activeBoard, refresh, loadLarkStatus]);

  const handleKickoff = useCallback(async () => {
    if (!activeBoard) return;
    setKickoffRunning(true);
    try {
      const r = await fetch(`/api/boards/${activeBoard.id}/kickoff`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '项目启动流水失败');
      await refresh();
      const failed = Array.isArray(d.items) ? d.items.filter((i: any) => i.error) : [];
      showToast(
        `🚀 启动流水完成：拆分 ${d.decomposedCount}/${d.candidateCount} 张待办，派发 ${d.dispatchedCardIds?.length || 0} 张任务` +
        `${failed.length > 0 ? `，失败 ${failed.length} 张` : ''}；Sprint ${d.sprintCreated ? '已新建激活' : '沿用'}。飞书已收到汇总。`,
        failed.length > 0 ? 'info' : 'success'
      );
    } catch (err: any) {
      showToast(`项目启动流水失败：${err?.message || err}`, 'error');
    } finally {
      setKickoffRunning(false);
    }
  }, [activeBoard, refresh]);

  const handleEditCard = useCallback((card: Card, opts?: { openLogs?: boolean }) => {
    setEditingCard(card);
    setEditingOpenLogs(!!opts?.openLogs);
  }, []);

  const handleLayoutChange = useCallback((items: Array<{ id: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }>) => {
    saveLayout(items);
  }, [saveLayout]);

const RANDOM_CARD_TITLES = [
  '实现核心功能特性',
  '优化系统接口性能',
  '重构前端组件结构',
  '完善数据持久化逻辑',
  '编写端到端自动化测试',
  '集成外部数据源 API',
  '排查并修复异常隐患',
  '设计新功能原型',
  '梳理业务需求与架构',
  '自动化发布流程配置',
];

function generateRandomCardTitle(count: number): string {
  const prefix = RANDOM_CARD_TITLES[count % RANDOM_CARD_TITLES.length];
  return `${prefix} #${count + 1}`;
}

  const handleAddCard = useCallback(async (title?: string) => {
    try {
      // Sidebar filter selection wins; otherwise the board's enabled (active)
      // sprint; otherwise Backlog.
      const finalTitle = (title && title.trim()) || generateRandomCardTitle(cards.length);
      await createCard({ title: finalTitle, sprint_id: pickDefaultSprintId(selectedSprintId, sprints) });
      showToast(`已创建卡片「${finalTitle}」，内容区点击标题可直接改名`, 'success');
    } catch (err: any) {
      showToast(`创建卡片失败：${err?.message || err}`, 'error');
    }
  }, [createCard, selectedSprintId, sprints, cards.length]);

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

  const handleToggleLayoutMode = useCallback(async (mode: 'free' | 'columns') => {
    if (!activeBoard || activeBoard.layout_mode === mode) return;
    try {
      await updateBoard(activeBoard.id, { layout_mode: mode });
    } catch (err: any) {
      showToast(`切换视图失败：${err?.message || err}`, 'error');
    }
  }, [activeBoard, updateBoard]);

  const handleAddCardToStatus = useCallback(async (status: CardStatus) => {
    try {
      const finalTitle = generateRandomCardTitle(cards.length);
      await createCard({
        title: finalTitle,
        status,
        sprint_id: pickDefaultSprintId(selectedSprintId, sprints),
      });
      showToast(`已在「${status}」列创建「${finalTitle}」，点击标题可直接改名`, 'success');
    } catch (err: any) {
      showToast(`创建卡片失败：${err?.message || err}`, 'error');
    }
  }, [createCard, selectedSprintId, sprints, cards.length]);

  const clearAllFilters = useCallback(() => {
    setFilter(EMPTY_FILTER);
    setSelectedSprintId(null);
  }, []);

  // Quick-add new card directly without prompt or input modal
  const focusNewCard = useCallback(() => {
    void handleAddCard();
  }, [handleAddCard]);

  // When the active board changes, clear filters
  useEffect(() => {
    setSelectedSprintId(null);
    setFilter(EMPTY_FILTER);
  }, [activeBoardId]);

  const needsDecisionCount = useMemo(() => {
    return cards.filter(c =>
      c.agent_status === 'awaiting_approval' ||
      c.agent_status === 'failed' ||
      c.status === 'review' ||
      c.clarify_state === 'waiting'
    ).length;
  }, [cards]);

  const filteredCards = useMemo(() => {
    const q = filter.query.trim().toLowerCase();
    const tagFilter = filter.tags
      .split(',')
      .map(t => t.trim().toLowerCase())
      .filter(Boolean);
    return cards.filter(c => {
      if (selectedSprintId !== null && c.sprint_id !== selectedSprintId) return false;
      if (filter.needsActionOnly) {
        const needsAction =
          c.agent_status === 'awaiting_approval' ||
          c.agent_status === 'failed' ||
          c.status === 'review' ||
          c.clarify_state === 'waiting';
        if (!needsAction) return false;
      }
      if (q && !c.title.toLowerCase().includes(q)) return false;
      if (filter.status && c.status !== filter.status) return false;
      if (filter.priority !== '' && c.priority !== Number(filter.priority)) return false;
      if (filter.source) {
        if (filter.source === 'external') {
          if (!c.source || c.source === 'local') return false;
        } else if (filter.source === 'local') {
          if (c.source && c.source !== 'local') return false;
        } else if (filter.source === 'feishu') {
          const isFeishu = (c.source && c.source.toLowerCase().includes('feishu'))
            || (c.external_url && c.external_url.toLowerCase().includes('feishu'));
          if (!isFeishu) return false;
        } else if (c.source !== filter.source) {
          return false;
        }
      }
      if (tagFilter.length > 0) {
        const cardTags = (c.tags ?? []).map(t => t.toLowerCase());
        if (!tagFilter.some(t => cardTags.includes(t))) return false;
      }
      return true;
    });
  }, [cards, selectedSprintId, filter]);

  const isFiltered = selectedSprintId !== null
    || Boolean(filter.query.trim() || filter.status || filter.priority !== '' || filter.tags.trim() || filter.source || filter.needsActionOnly);


  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target?.getAttribute('contenteditable') === 'true');
      if (isInput) return;

      if (e.key === 'Escape') {
        if (showHelp) {
          e.preventDefault();
          setShowHelp(false);
          return;
        }
        if (editingCard) {
          e.preventDefault();
          setEditingCard(null);
          return;
        }
        if (showRepoModal || showDevServerModal || showWebviewModal || showReleaseModal || showSources || showTrendingModal || showAgentFleetModal) {
          e.preventDefault();
          setShowRepoModal(false);
          setShowDevServerModal(false);
          setShowWebviewModal(false);
          setShowReleaseModal(false);
          setShowSources(false);
          setShowTrendingModal(false);
          setShowAgentFleetModal(false);
          return;
        }
      }

      // Don't hijack browser/editor combos like Cmd+R, Cmd+S
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();

      if (key === 'n') {
        e.preventDefault();
        focusNewCard();
      } else if (key === 'a') {
        e.preventDefault();
        setShowAgentFleetModal(v => !v);
      } else if (key === 's') {
        e.preventDefault();
        setShowSidebar(v => !v);
      } else if (key === 't') {
        e.preventDefault();
        setShowTimeline(v => !v);
      } else if (key === 'v') {
        e.preventDefault();
        if (activeBoard) {
          handleToggleLayoutMode(activeBoard.layout_mode === 'columns' ? 'free' : 'columns');
        }
      } else if (key === 'g') {
        e.preventDefault();
        setShowRepoModal(v => !v);
      } else if (key === 'd') {
        e.preventDefault();
        setShowDevServerModal(v => !v);
      } else if (key === 'p') {
        e.preventDefault();
        setShowWebviewModal(v => !v);
      } else if (key === 'r') {
        e.preventDefault();
        setShowReleaseModal(v => !v);
      } else if (key === 'e') {
        e.preventDefault();
        setShowSources(v => !v);
      } else if (key === 'h') {
        e.preventDefault();
        setShowTrendingModal(v => !v);
      } else if (key === 'z') {
        e.preventDefault();
        onToggleImmersive?.();
      } else if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '?') {
        e.preventDefault();
        setShowHelp(v => !v);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    editingCard, showHelp, focusNewCard, showRepoModal, showDevServerModal,
    showWebviewModal, showReleaseModal, showSources, showTrendingModal, showAgentFleetModal,
    activeBoard, handleToggleLayoutMode, onToggleImmersive
  ]);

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
      {!isImmersive && (
        <BoardTabs
          boards={boards}
          activeBoardId={activeBoardId}
          onSelect={setActiveBoardId}
          onCreate={handleCreateBoard}
          onDelete={handleDeleteBoard}
        />
      )}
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
        needsDecisionCount={needsDecisionCount}
        onSyncSources={handleSyncAllSources}
        isSyncingSources={isSyncingSources}
        lastSyncedText={lastSyncedText}
        larkListenerStatus={larkListenerStatus}
        onOpenSources={() => setShowSources(true)}
        sourcesAlert={sourcesAlert}
        isImmersive={isImmersive}
        onToggleImmersive={onToggleImmersive}
        onOpenArchiveTrash={() => setShowArchiveTrash(true)}
        onImportBoard={(importedBoardId) => {
          setActiveBoardId(importedBoardId);
          refresh();
        }}
      />
      {/* Feishu / Sources Alert Banner */}
      {sourcesAlert.hasError && (
        <div className="bg-amber-50/95 border-b border-amber-200 px-4 py-2 flex items-center justify-between text-xs text-amber-900 shadow-xs z-10">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-2 w-2 relative flex-shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
            </span>
            <span className="font-semibold flex-shrink-0">飞书数据源提示：</span>
            <span className="truncate">{sourcesAlert.message || '飞书 CLI 凭证失效或未绑定，将无法正常拉取飞书待办任务。'}</span>
          </div>
          <button
            onClick={() => setShowSources(true)}
            className="ml-3 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer flex-shrink-0 shadow-xs"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>重新扫码绑定</span>
          </button>
        </div>
      )}
      <div className="flex-1 flex min-h-0">
        <BoardActivityBar
          board={activeBoard}
          layoutMode={activeBoard.layout_mode || 'free'}
          onToggleLayoutMode={handleToggleLayoutMode}
          onNewCard={focusNewCard}
          onOpenRepo={() => setShowRepoModal(v => !v)}
          onOpenDevServer={() => setShowDevServerModal(v => !v)}
          devServerStatus={devServerStatus}
          onOpenWebview={() => setShowWebviewModal(v => !v)}
          onOpenReleaseApproval={() => setShowReleaseModal(v => !v)}
          onOpenSources={() => setShowSources(v => !v)}
          onOpenTrending={() => setShowTrendingModal(v => !v)}
          onOpenAgentFleet={() => setShowAgentFleetModal(v => !v)}
          onKickoff={() => void handleKickoff()}
          kickoffRunning={kickoffRunning}
          onOpenMemory={() => setShowMemoryModal(true)}
          showSidebar={showSidebar}
          onToggleSidebar={() => setShowSidebar(v => !v)}
          showTimeline={showTimeline}
          onToggleTimeline={() => setShowTimeline(v => !v)}
          isImmersive={isImmersive}
          onToggleImmersive={onToggleImmersive}
          onOpenHelp={() => setShowHelp(true)}
        />
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* ── 本项目选用的已发行 Agent 与角色分工状态栏 ─────────────────── */}
          {(() => {
            const publishedNodes = agentNodes.filter(n => n.status !== 'disabled');
            const enabledIds = Array.isArray(activeBoard.enabled_node_ids) ? activeBoard.enabled_node_ids : [];
            const projectNodes = enabledIds.length > 0
              ? publishedNodes.filter(n => enabledIds.includes(n.id))
              : publishedNodes;
            const roleBindings = activeBoard.role_node_bindings || {};

            return publishedNodes.length > 0 ? (
              <div className="bg-white border-b border-slate-200 px-3 py-1.5 flex items-center justify-between gap-2 text-xs shrink-0 overflow-x-auto">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => setShowAgentFleetModal(true)}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 font-semibold border border-indigo-200 hover:bg-indigo-100 transition-colors shrink-0 cursor-pointer"
                    title="配置本项目选用的 Agent 节点与前后端/联调/部署角色绑定 (快捷键 A)"
                  >
                    <Cpu className="w-3.5 h-3.5 text-indigo-600" />
                    <span>本项目协作 Agent ({projectNodes.length}/{publishedNodes.length})</span>
                  </button>
                  <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
                    {projectNodes.map(node => {
                      const remPct = Math.max(0, Math.round((1 - (node.quota_usage_ratio ?? 0)) * 100));
                      const isAllowed = node.quota_allowed !== false && node.status === 'online';
                      const isQuotaLimited = node.status === 'quota_exhausted' || (!isAllowed && node.status === 'online');
                      const boundRoles = Object.entries(roleBindings)
                        .filter(([, nid]) => nid === node.id)
                        .map(([r]) => r as keyof typeof ROLE_META);
                      return (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => setShowAgentFleetModal(true)}
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border transition-colors shrink-0 cursor-pointer ${
                            !isAllowed
                              ? 'bg-amber-50/70 border-amber-200 text-amber-800'
                              : (node.active_runs ?? 0) > 0
                              ? 'bg-emerald-50/80 border-emerald-300 text-emerald-900'
                              : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                          title={`${node.name} (${node.transport.toUpperCase()}) · 今日运行 ${node.used_runs_today}/${node.daily_max_runs || '∞'} 次 · 剩余额度 ${remPct}%${node.quota_reason ? ` · ${node.quota_reason}` : ''}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            (node.active_runs ?? 0) > 0
                              ? 'bg-emerald-500 animate-pulse'
                              : isAllowed
                              ? 'bg-emerald-500'
                              : isQuotaLimited
                              ? 'bg-amber-500'
                              : 'bg-slate-400'
                          }`} />
                          <span className="font-medium truncate max-w-[120px]">{node.name}</span>
                          {node.transport === 'ssh' && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] px-1 rounded bg-purple-100 text-purple-700 font-mono">
                              <Server className="w-2.5 h-2.5" />SSH
                            </span>
                          )}
                          {boundRoles.length > 0 ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] px-1 rounded bg-indigo-100 text-indigo-800 font-medium">
                              绑定:{boundRoles.map(r => (ROLE_META[r]?.label || r).slice(0, 4)).join('/')}
                            </span>
                          ) : (
                            <span className="hidden sm:inline-flex items-center gap-0.5">
                              {node.roles.slice(0, 3).map(r => (
                                <span key={r} className="text-[10px]" title={ROLE_META[r]?.label || r}>
                                  {(ROLE_META[r]?.label || '🤖').slice(0, 2)}
                                </span>
                              ))}
                            </span>
                          )}
                          <span className="text-[10px] font-mono text-slate-500">
                            {node.used_runs_today}/{node.daily_max_runs || '∞'}
                          </span>
                          {isQuotaLimited && (
                            <ShieldAlert className="w-3 h-3 text-amber-600" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowAgentFleetModal(true)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                  >
                    <Settings2 className="w-3 h-3" />
                    <span>项目选用与分工</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { window.location.hash = '#fleet'; }}
                    className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded text-[11px] text-slate-500 hover:text-indigo-600 hover:bg-slate-100 cursor-pointer"
                    title="前往顶部全局「Agent 发行中心」注册新机器或调整配额"
                  >
                    <span>全局发行中心</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ) : null;
          })()}
          <div className="flex-1 overflow-auto bg-slate-50 min-h-0 flex flex-col">
            {activeBoard.layout_mode === 'columns' ? (
              <BoardColumnView
                cards={filteredCards}
                onEditCard={handleEditCard}
                onDeleteCard={deleteCard}
                onStatusChange={handleCardStatus}
                onInlineSave={handleInlineSave}
                onDispatch={handleQuickDispatch}
                sprints={sprints}
                onSprintChange={handleCardSprint}
                onAddCardToStatus={handleAddCardToStatus}
                isFiltered={isFiltered}
                onClearFilter={clearAllFilters}
                onAddClick={focusNewCard}
                onRefresh={() => refresh()}
              />
            ) : (
              <div className="flex-1 overflow-auto p-3 min-h-0">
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
            )}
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
      <Suspense fallback={null}>
        {editingCard && activeBoard && (
          <CardDetailModal
          card={editingCard}
          autoOpenLogs={editingOpenLogs}
          board={activeBoard}
          sprints={sprints}
          allCards={cards}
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
          onRefreshBoard={() => {
            void refresh();
            void loadAgentNodes();
          }}
        />
      )}
      {showMemoryModal && activeBoard && (
        <ErrorBoundary fallbackTitle="项目记忆面板遇到异常" onReset={() => setShowMemoryModal(false)}>
          <ProjectMemoryModal board={activeBoard} onClose={() => setShowMemoryModal(false)} />
        </ErrorBoundary>
      )}
      {showAgentFleetModal && activeBoard && (
        <ErrorBoundary fallbackTitle="项目 Agent 选用与分工配置弹窗遇到异常" onReset={() => setShowAgentFleetModal(false)}>
          <BoardAgentBindingModal
            board={activeBoard}
            onClose={() => setShowAgentFleetModal(false)}
            onUpdateBoard={async (patch) => {
              await updateBoard(activeBoard.id, patch);
              await loadAgentNodes();
              await refresh();
            }}
          />
        </ErrorBoundary>
      )}
      {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}
      {showArchiveTrash && activeBoard && (
        <ArchiveTrashModal
          boardId={activeBoard.id}
          onClose={() => setShowArchiveTrash(false)}
          onCardRestored={() => refresh()}
        />
      )}
      {showSources && activeBoard && (
        <SourcesModal
          boardId={activeBoard.id}
          onClose={() => {
            setShowSources(false);
            checkSourcesHealth();
          }}
          onImported={() => {
            refresh();
            checkSourcesHealth();
          }}
        />
      )}
      {showRepoModal && activeBoard && (
        <ErrorBoundary fallbackTitle="项目代码仓弹窗加载遇到异常" onReset={() => setShowRepoModal(false)}>
          <ProjectRepoModal
            board={activeBoard}
            isOpen={showRepoModal}
            onClose={() => setShowRepoModal(false)}
            onUpdateBoard={async (patch) => {
              await updateBoard(activeBoard.id, patch);
              await refresh();
            }}
          />
        </ErrorBoundary>
      )}
      {showDevServerModal && activeBoard && (
        <ErrorBoundary fallbackTitle="本地服务控制台渲染遇到异常" onReset={() => setShowDevServerModal(false)}>
          <DevServerModal
            boardId={activeBoard.id}
            workingDir={activeBoard.working_dir || undefined}
            onClose={() => setShowDevServerModal(false)}
            onStatusChange={(newStatus) => setDevServerStatus(newStatus)}
          />
        </ErrorBoundary>
      )}
      {showWebviewModal && (
        <WebviewPreviewModal
          initialUrl={devServerStatus?.url || 'http://localhost:4001'}
          boardId={activeBoard?.id}
          onClose={() => setShowWebviewModal(false)}
        />
      )}
      {showReleaseModal && activeBoard && (
        <ReleaseApprovalModal
          board={activeBoard}
          cards={cards}
          onClose={() => setShowReleaseModal(false)}
        />
      )}
      {showTrendingModal && activeBoard && (
        <ErrorBoundary fallbackTitle="全网热点发现弹窗渲染遇到异常" onReset={() => setShowTrendingModal(false)}>
          <TrendingHubModal
            boardId={activeBoard.id}
            boardTitle={activeBoard.title}
            onClose={() => setShowTrendingModal(false)}
            onCardCreated={() => refresh()}
          />
        </ErrorBoundary>
      )}
      <BoardChatDrawer boardId={activeBoard?.id ?? null} />
      </Suspense>
    </div>
  );
}
