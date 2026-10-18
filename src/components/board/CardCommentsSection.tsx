import { useState, useEffect, useCallback } from 'react';
import { MessageSquare, Send, Trash2, Loader2, Sparkles, User, ExternalLink, Check } from 'lucide-react';
import type { Card, CardComment } from '../../types';
import { showToast } from '../feedback';

interface Props {
  boardId: string;
  card: Card;
}

export default function CardCommentsSection({ boardId, card }: Props) {
  const [comments, setComments] = useState<CardComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [content, setContent] = useState('');
  const [author, setAuthor] = useState(() => {
    try {
      return localStorage.getItem('comment_author_name') || '开发者';
    } catch {
      return '开发者';
    }
  });
  const [syncToFeishu, setSyncToFeishu] = useState(Boolean(card.external_ref));
  const [submitting, setSubmitting] = useState(false);

  const loadComments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/cards/${card.id}/comments`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.comments)) {
        setComments(data.comments);
      }
    } catch { /* best effort */ }
    finally {
      setLoading(false);
    }
  }, [boardId, card.id]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!content.trim() || submitting) return;

    setSubmitting(true);
    try {
      localStorage.setItem('comment_author_name', author);
      const res = await fetch(`/api/boards/${boardId}/cards/${card.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          author: author.trim(),
          content: content.trim(),
          syncToFeishu,
        }),
      });

      const data = await res.json();
      if (res.ok && data.ok) {
        setContent('');
        void loadComments();
        showToast(data.message || '评论已发表', 'success');
      } else {
        showToast(data.error || '发表评论失败', 'error');
      }
    } catch (err: any) {
      showToast(`发表失败: ${err?.message || err}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    try {
      const res = await fetch(`/api/boards/${boardId}/cards/${card.id}/comments/${commentId}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setComments(prev => prev.filter(c => c.id !== commentId));
        showToast('评论已删除', 'success');
      }
    } catch {
      showToast('删除失败', 'error');
    }
  };

  const isFeishuCard = Boolean(card.external_ref && (card.source?.includes('feishu') || card.external_url?.includes('feishu')));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
          <MessageSquare className="w-3.5 h-3.5 text-indigo-600" />
          <span>任务讨论与飞书同步 ({comments.length})</span>
        </div>
        {loading && <Loader2 className="w-3 h-3 animate-spin text-slate-400" />}
      </div>

      {/* Comments List */}
      <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
        {comments.length === 0 ? (
          <div className="py-6 text-center text-slate-400 italic text-xs bg-slate-50/60 rounded-lg border border-slate-100">
            暂无讨论记录。输入下方内容以发表研发备注或同步飞书任务讨论。
          </div>
        ) : (
          comments.map(c => {
            const timeStr = c.created_at ? new Date(c.created_at).toLocaleString() : '';
            return (
              <div
                key={c.id}
                className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg text-xs space-y-1 group hover:border-slate-300 transition-colors"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <div className="flex items-center gap-1.5 font-medium text-slate-700">
                    <div className="w-4 h-4 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[9px] font-bold">
                      {c.author.slice(0, 1).toUpperCase()}
                    </div>
                    <span>{c.author}</span>
                    <span className="text-slate-400 font-normal">{timeStr}</span>
                    {c.source === 'feishu' && (
                      <span className="px-1 py-0.2 rounded bg-blue-100 text-blue-700 text-[10px] scale-90">飞书</span>
                    )}
                  </div>
                  <button
                    onClick={() => handleDelete(c.id)}
                    className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-rose-600 transition-opacity"
                    title="删除评论"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
                <div className="text-slate-800 whitespace-pre-wrap leading-relaxed pl-5">
                  {c.content}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Input box */}
      <form onSubmit={handleSubmit} className="space-y-2 pt-1 border-t border-slate-100">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <User className="w-3 h-3" />
            <span>署名:</span>
          </div>
          <input
            type="text"
            value={author}
            onChange={e => setAuthor(e.target.value)}
            className="px-2 py-0.5 border border-slate-200 rounded text-xs text-slate-700 w-24 bg-white focus:outline-indigo-500"
            placeholder="昵称"
          />
          {isFeishuCard && (
            <label className="flex items-center gap-1 text-[11px] text-slate-600 ml-auto cursor-pointer select-none">
              <input
                type="checkbox"
                checked={syncToFeishu}
                onChange={e => setSyncToFeishu(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>同步发送至飞书任务</span>
            </label>
          )}
        </div>

        <div className="flex gap-2">
          <textarea
            rows={2}
            value={content}
            onChange={e => setContent(e.target.value)}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                void handleSubmit();
              }
            }}
            placeholder="输入讨论或答复（支持 ⌘+Enter 快捷发表）…"
            className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-800 bg-white focus:outline-indigo-500 focus:border-indigo-500 resize-none leading-relaxed"
          />
          <button
            type="submit"
            disabled={!content.trim() || submitting}
            className="self-end px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 transition-colors shadow-xs flex items-center gap-1"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>发送</span>
          </button>
        </div>
      </form>
    </div>
  );
}
