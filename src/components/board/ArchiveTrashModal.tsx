import { useState, useEffect, useCallback } from 'react';
import { X, Archive, Trash2, RotateCcw, AlertTriangle, Loader2 } from 'lucide-react';
import type { Card } from '../../types';
import { confirmDialog, showToast } from '../feedback';

interface Props {
  boardId: string;
  onClose: () => void;
  onCardRestored?: () => void;
}

export default function ArchiveTrashModal({ boardId, onClose, onCardRestored }: Props) {
  const [tab, setTab] = useState<'archive' | 'trash'>('archive');
  const [archivedCards, setArchivedCards] = useState<Card[]>([]);
  const [trashedCards, setTrashedCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchCards = useCallback(async () => {
    setLoading(true);
    try {
      const [archRes, trashRes] = await Promise.all([
        fetch(`/api/boards/${boardId}/cards?archived=true`),
        fetch(`/api/boards/${boardId}/cards?trash=true`),
      ]);
      if (archRes.ok) {
        const d = await archRes.json();
        setArchivedCards(d.cards || []);
      }
      if (trashRes.ok) {
        const d = await trashRes.json();
        setTrashedCards(d.cards || []);
      }
    } catch {
      showToast('加载归档与回收站数据失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    fetchCards();
  }, [fetchCards]);

  const handleUnarchive = async (cardId: string) => {
    try {
      const r = await fetch(`/api/boards/${boardId}/cards/${cardId}/unarchive`, { method: 'POST' });
      if (r.ok) {
        showToast('已解除归档并恢复到看板', 'success');
        fetchCards();
        onCardRestored?.();
      }
    } catch {
      showToast('恢复归档卡片失败', 'error');
    }
  };

  const handleMoveToTrash = async (cardId: string) => {
    try {
      const r = await fetch(`/api/boards/${boardId}/cards/${cardId}/trash`, { method: 'POST' });
      if (r.ok) {
        showToast('已移入回收站', 'info');
        fetchCards();
        onCardRestored?.();
      }
    } catch {
      showToast('移入回收站失败', 'error');
    }
  };

  const handleRestoreFromTrash = async (cardId: string) => {
    try {
      const r = await fetch(`/api/boards/${boardId}/cards/${cardId}/restore`, { method: 'POST' });
      if (r.ok) {
        showToast('已从回收站恢复到看板', 'success');
        fetchCards();
        onCardRestored?.();
      }
    } catch {
      showToast('恢复卡片失败', 'error');
    }
  };

  const handleDeletePermanently = async (cardId: string) => {
    const ok = await confirmDialog({
      title: '永久删除卡片？',
      message: '该卡片及其所有检查项将被物理删除，无法撤销。',
      danger: true,
      confirmText: '永久删除',
    });
    if (!ok) return;

    try {
      const r = await fetch(`/api/boards/${boardId}/cards/${cardId}`, { method: 'DELETE' });
      if (r.ok) {
        showToast('卡片已彻底删除', 'success');
        fetchCards();
      }
    } catch {
      showToast('删除失败', 'error');
    }
  };

  const handleEmptyTrash = async () => {
    const ok = await confirmDialog({
      title: '清空回收站？',
      message: `确定要永久清空回收站中的 ${trashedCards.length} 张卡片吗？此操作无法撤销。`,
      danger: true,
      confirmText: '全部清空',
    });
    if (!ok) return;

    try {
      const r = await fetch(`/api/boards/${boardId}/trash`, { method: 'DELETE' });
      if (r.ok) {
        showToast('回收站已清空', 'success');
        fetchCards();
      }
    } catch {
      showToast('清空回收站失败', 'error');
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[80vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Archive className="w-4 h-4 text-slate-700" />
            <h3 className="font-semibold text-slate-800 text-sm">看板归档与回收站</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="px-5 pt-3 pb-2 flex items-center justify-between border-b border-slate-100 bg-slate-50/50">
          <div className="flex gap-2">
            <button
              onClick={() => setTab('archive')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${
                tab === 'archive'
                  ? 'bg-white text-indigo-700 shadow-xs border border-slate-200 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              <span>已归档 ({archivedCards.length})</span>
            </button>
            <button
              onClick={() => setTab('trash')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${
                tab === 'trash'
                  ? 'bg-white text-rose-700 shadow-xs border border-slate-200 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>回收站 ({trashedCards.length})</span>
            </button>
          </div>

          {tab === 'trash' && trashedCards.length > 0 && (
            <button
              onClick={handleEmptyTrash}
              className="text-xs text-rose-600 hover:text-rose-800 font-medium px-2.5 py-1 rounded hover:bg-rose-50 transition-colors flex items-center gap-1"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>清空回收站</span>
            </button>
          )}
        </div>

        {/* Content List */}
        <div className="p-5 flex-1 overflow-y-auto space-y-2">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400 text-xs gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>正在加载卡片…</span>
            </div>
          ) : tab === 'archive' ? (
            archivedCards.length === 0 ? (
              <div className="text-center py-12 text-slate-400 text-xs">
                暂无归档卡片。已完成的卡片可通过批量操作或卡片菜单归档沉淀。
              </div>
            ) : (
              archivedCards.map(c => (
                <div
                  key={c.id}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-200 bg-white hover:border-slate-300 transition-colors gap-3"
                >
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-xs text-slate-800 truncate">{c.title}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                      <span className="capitalize">{c.status}</span>
                      <span>•</span>
                      <span>归档时间: {c.archived_at ? new Date(c.archived_at).toLocaleString() : '—'}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleUnarchive(c.id)}
                      className="px-2.5 py-1 text-xs text-indigo-600 hover:bg-indigo-50 border border-indigo-200 rounded font-medium flex items-center gap-1 cursor-pointer"
                      title="撤销归档，放回看板"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>恢复</span>
                    </button>
                    <button
                      onClick={() => handleMoveToTrash(c.id)}
                      className="p-1 text-slate-400 hover:text-rose-600 rounded hover:bg-rose-50 cursor-pointer"
                      title="移入回收站"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )
          ) : trashedCards.length === 0 ? (
            <div className="text-center py-12 text-slate-400 text-xs">
              回收站为空。
            </div>
          ) : (
            trashedCards.map(c => (
              <div
                key={c.id}
                className="flex items-center justify-between p-3 rounded-lg border border-slate-200 bg-white hover:border-slate-300 transition-colors gap-3"
              >
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-xs text-slate-800 truncate line-through opacity-75">{c.title}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                    <span className="capitalize">{c.status}</span>
                    <span>•</span>
                    <span>删除时间: {c.deleted_at ? new Date(c.deleted_at).toLocaleString() : '—'}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleRestoreFromTrash(c.id)}
                    className="px-2.5 py-1 text-xs text-emerald-600 hover:bg-emerald-50 border border-emerald-200 rounded font-medium flex items-center gap-1 cursor-pointer"
                    title="从回收站恢复至看板"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>还原</span>
                  </button>
                  <button
                    onClick={() => handleDeletePermanently(c.id)}
                    className="px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 border border-rose-200 rounded font-medium cursor-pointer"
                    title="永久彻底删除"
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-medium rounded-lg shadow-2xs"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
