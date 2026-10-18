import { useState, useEffect } from 'react';
import { X, Send, BellRing, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { Board, Card } from '../../types';
import { showToast } from '../feedback';

interface Props {
  board: Board;
  card: Card;
  onClose: () => void;
}

export default function LarkBroadcastModal({ board, card, onClose }: Props) {
  const [webhookUrl, setWebhookUrl] = useState('');
  const [eventType, setEventType] = useState<'done' | 'review' | 'manual'>(
    card.status === 'done' ? 'done' : (card.status === 'review' ? 'review' : 'manual')
  );
  const [summary, setSummary] = useState('');
  const [sending, setSending] = useState(false);
  const [sentResult, setSentResult] = useState<{ success: boolean; message: string } | null>(null);

  useEffect(() => {
    // Read cached webhook url
    const cached = localStorage.getItem('lark_webhook_url') || '';
    setWebhookUrl(cached);

    // Initial default summary
    const defaultSum = card.description
      ? card.description.slice(0, 150)
      : `研发任务「${card.title}」已进入【${card.status}】阶段。`;
    setSummary(defaultSum);
  }, [card]);

  const handleBroadcast = async () => {
    setSending(true);
    setSentResult(null);

    // Persist webhook url locally for convenience
    if (webhookUrl.trim()) {
      localStorage.setItem('lark_webhook_url', webhookUrl.trim());
    }

    try {
      const res = await fetch(`/api/boards/${board.id}/cards/${card.id}/broadcast-lark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: webhookUrl.trim() || undefined,
          eventType,
          summary: summary.trim(),
        }),
      });

      const data = await res.json();
      setSentResult(data);
      if (res.ok && data.success) {
        showToast('已成功推送飞书群卡片通知！', 'success');
        setTimeout(() => onClose(), 1500);
      } else {
        showToast(data.message || '飞书推送失败', 'error');
      }
    } catch (e: any) {
      setSentResult({ success: false, message: `网络请求失败: ${e?.message || e}` });
      showToast(`网络请求失败: ${e?.message || e}`, 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center text-blue-600">
              <BellRing className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-800 text-sm">飞书群进展播报</h3>
              <p className="text-[11px] text-slate-500">向项目飞书群推送格式化研发进度卡片</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <div className="p-5 space-y-4 text-xs">
          {/* Target Task info */}
          <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-[11px] text-slate-500">当前任务</div>
            <div className="font-medium text-slate-800 text-xs mt-0.5 truncate">{card.title}</div>
          </div>

          {/* Event Type selector */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">通知类型</label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setEventType('done')}
                className={`py-1.5 px-2 rounded-lg border text-center transition-all ${
                  eventType === 'done'
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-800 font-semibold'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                🎉 研发完成
              </button>
              <button
                type="button"
                onClick={() => setEventType('review')}
                className={`py-1.5 px-2 rounded-lg border text-center transition-all ${
                  eventType === 'review'
                    ? 'border-teal-500 bg-teal-50 text-teal-800 font-semibold'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                🔍 待评审/验收
              </button>
              <button
                type="button"
                onClick={() => setEventType('manual')}
                className={`py-1.5 px-2 rounded-lg border text-center transition-all ${
                  eventType === 'manual'
                    ? 'border-blue-500 bg-blue-50 text-blue-800 font-semibold'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                📢 进展同步
              </button>
            </div>
          </div>

          {/* Webhook URL */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              飞书群自定义机器人 Webhook 地址
            </label>
            <input
              type="text"
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/xxxx（选填，留空使用环境变量）"
              value={webhookUrl}
              onChange={e => setWebhookUrl(e.target.value)}
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-mono text-slate-800 placeholder-slate-400 focus:outline-blue-500"
            />
          </div>

          {/* Summary text */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">成果 / 进展说明</label>
            <textarea
              rows={4}
              value={summary}
              onChange={e => setSummary(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-blue-500 resize-none leading-relaxed"
              placeholder="简要写写这次完成的重点或需要测试人员注意的要点…"
            />
          </div>

          {/* Status feedback */}
          {sentResult && (
            <div
              className={`p-2.5 rounded-lg flex items-center gap-2 text-xs ${
                sentResult.success
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-rose-50 text-rose-800 border border-rose-200'
              }`}
            >
              {sentResult.success ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
              )}
              <span className="truncate">{sentResult.message}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-medium transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleBroadcast}
            disabled={sending}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 text-xs font-medium disabled:opacity-50 transition-colors shadow-xs"
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>{sending ? '推送中…' : '立即推送至群聊'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
