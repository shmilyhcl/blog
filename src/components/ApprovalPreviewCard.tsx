import React, { useState, useEffect, useCallback } from 'react';
import { ShieldAlert, Sparkles, RefreshCw, CheckCircle2, XCircle, Loader2, ChevronDown } from 'lucide-react';

export interface ApprovalSummaryData {
  title: string;
  what_it_will_do: string;
  why_needs_approval: string;
  impact_scope: string;
  risk_level: 'low' | 'medium' | 'high';
  recommendation: 'approve' | 'caution' | 'reject';
  recommendation_reason: string;
  raw_detail: string;
  modelUsed?: string;
}

interface ApprovalPreviewCardProps {
  runId: string;
  fallbackReason?: string | null;
  theme?: 'light' | 'dark';
  showFeedbackInput?: boolean;
  feedback?: string;
  onFeedbackChange?: (val: string) => void;
  onApprove: () => Promise<void> | void;
  onReject: () => Promise<void> | void;
}

const RISK_META = {
  low: { label: '🟢 低风险', light: 'bg-emerald-100 text-emerald-800 border-emerald-300', dark: 'bg-emerald-950/60 text-emerald-300 border-emerald-700/60' },
  medium: { label: '🟡 中风险', light: 'bg-amber-100 text-amber-800 border-amber-300', dark: 'bg-amber-950/60 text-amber-300 border-amber-700/60' },
  high: { label: '🔴 高风险', light: 'bg-rose-100 text-rose-800 border-rose-300', dark: 'bg-rose-950/60 text-rose-300 border-rose-700/60' },
};

const REC_META = {
  approve: { label: '✅ 建议放行', light: 'bg-emerald-50 text-emerald-700 border-emerald-300', dark: 'bg-emerald-900/40 text-emerald-300 border-emerald-700/50' },
  caution: { label: '⚠️ 建议核对', light: 'bg-amber-50 text-amber-800 border-amber-300', dark: 'bg-amber-900/40 text-amber-300 border-amber-700/50' },
  reject: { label: '⛔ 建议阻断', light: 'bg-rose-50 text-rose-700 border-rose-300', dark: 'bg-rose-900/40 text-rose-300 border-rose-700/50' },
};

export default function ApprovalPreviewCard({
  runId,
  fallbackReason,
  theme = 'light',
  showFeedbackInput = false,
  feedback = '',
  onFeedbackChange,
  onApprove,
  onReject,
}: ApprovalPreviewCardProps) {
  const [summary, setSummary] = useState<ApprovalSummaryData | null>(null);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  const loadSummary = useCallback(async (refresh = false) => {
    if (!runId) return;
    setLoading(true);
    try {
      const url = `/api/agent/runs/${encodeURIComponent(runId)}/approval-summary${refresh ? '?refresh=1' : ''}`;
      const r = await fetch(url);
      const d = await r.json();
      if (r.ok && d.summary) {
        setSummary(d.summary);
      }
    } catch {
      // Keep fallback visible
    } finally {
      setLoading(false);
    }
  }, [runId]);

  useEffect(() => {
    void loadSummary(false);
  }, [loadSummary]);

  const isDark = theme === 'dark';
  const risk = RISK_META[summary?.risk_level || 'medium'];
  const rec = REC_META[summary?.recommendation || 'caution'];

  return (
    <div
      className={`text-xs rounded-lg border p-3 space-y-2.5 animate-fadeIn ${
        isDark
          ? 'bg-slate-900/95 border-amber-500/40 text-slate-200'
          : 'bg-amber-50/90 border-amber-300 text-amber-950'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <ShieldAlert className={`w-4 h-4 flex-shrink-0 animate-pulse ${isDark ? 'text-amber-400' : 'text-amber-600'}`} />
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={`font-bold text-xs ${isDark ? 'text-amber-300' : 'text-amber-900'}`}>
                待人工审批 · AgnesAI 摘要预览
              </span>
              {summary?.modelUsed && (
                <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded ${isDark ? 'bg-slate-800 text-indigo-300' : 'bg-white text-indigo-700 border border-indigo-200'}`}>
                  <Sparkles className="w-2.5 h-2.5 inline mr-0.5" />
                  {summary.modelUsed}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {summary && (
            <>
              <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${isDark ? risk.dark : risk.light}`}>
                {risk.label}
              </span>
              <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${isDark ? rec.dark : rec.light}`}>
                {rec.label}
              </span>
            </>
          )}
          <button
            type="button"
            onClick={() => void loadSummary(true)}
            disabled={loading}
            className={`p-1 rounded transition-colors cursor-pointer disabled:opacity-50 ${
              isDark ? 'hover:bg-slate-800 text-slate-400 hover:text-slate-200' : 'hover:bg-amber-100 text-amber-700'
            }`}
            title="重新让 AI 总结审批原因"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Body: AI Summary or Loading */}
      {loading && !summary ? (
        <div className={`flex items-center gap-2 py-3 px-2.5 rounded border text-[11px] ${
          isDark ? 'bg-slate-950/60 border-slate-800 text-indigo-300' : 'bg-white/90 border-amber-200 text-amber-800'
        }`}>
          <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
          <span>AgnesAI 正在分析拦截上下文，为您总结「为何需要审批」与风险评估…</span>
        </div>
      ) : summary ? (
        <div className={`rounded-lg border p-2.5 space-y-2 text-[11px] leading-relaxed ${
          isDark ? 'bg-slate-950/80 border-slate-800' : 'bg-white border-amber-200/90'
        }`}>
          <div className={`font-bold text-xs ${isDark ? 'text-white' : 'text-slate-900'}`}>
            {summary.title}
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            <div>
              <span className={`font-semibold ${isDark ? 'text-indigo-300' : 'text-indigo-700'}`}>📌 即将执行的操作：</span>
              <span className={isDark ? 'text-slate-200' : 'text-slate-700'}>{summary.what_it_will_do}</span>
            </div>
            <div>
              <span className={`font-semibold ${isDark ? 'text-amber-300' : 'text-amber-800'}`}>🛡️ 为什么需要审批：</span>
              <span className={isDark ? 'text-slate-200' : 'text-slate-700'}>{summary.why_needs_approval}</span>
            </div>
            <div>
              <span className={`font-semibold ${isDark ? 'text-purple-300' : 'text-purple-700'}`}>💥 影响范围与可逆性：</span>
              <span className={isDark ? 'text-slate-300' : 'text-slate-600'}>{summary.impact_scope}</span>
            </div>
            <div className={`p-2 rounded border ${
              isDark ? 'bg-slate-900 border-slate-700/80 text-slate-200' : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}>
              <span className="font-semibold">💡 AI 审批建议：</span>
              {summary.recommendation_reason}
            </div>
          </div>

          {/* Collapsible raw detail */}
          {(summary.raw_detail || fallbackReason) && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowRaw(v => !v)}
                className={`text-[10px] font-medium flex items-center gap-1 cursor-pointer ${
                  isDark ? 'text-slate-400 hover:text-slate-200' : 'text-amber-700 hover:text-amber-900'
                }`}
              >
                <ChevronDown className={`w-3 h-3 transition-transform ${showRaw ? 'rotate-180' : ''}`} />
                <span>{showRaw ? '收起原始拦截详情' : '查看原始拦截详情'}</span>
              </button>
              {showRaw && (
                <pre className={`mt-1.5 p-2 rounded font-mono text-[10px] whitespace-pre-wrap break-all max-h-36 overflow-y-auto border ${
                  isDark ? 'bg-black/60 border-slate-800 text-slate-300' : 'bg-slate-900 border-slate-800 text-amber-200'
                }`}>
                  {summary.raw_detail || fallbackReason}
                </pre>
              )}
            </div>
          )}
        </div>
      ) : fallbackReason ? (
        <div className={`p-2 rounded font-mono text-[11px] whitespace-pre-wrap border ${
          isDark ? 'bg-slate-950 border-slate-800 text-amber-200' : 'bg-white/90 border-amber-200 text-amber-900'
        }`}>
          {fallbackReason}
        </div>
      ) : null}

      {/* Optional steering feedback input */}
      {showFeedbackInput && onFeedbackChange && (
        <div className={`space-y-1 p-2 rounded border ${isDark ? 'bg-slate-950/60 border-slate-800' : 'bg-white/80 border-amber-200'}`}>
          <label className={`text-[10px] font-mono font-medium block ${isDark ? 'text-slate-400' : 'text-amber-800'}`}>
            👤 人工引导指令 (可选，放行时一并传达给 Agent)
          </label>
          <textarea
            placeholder="例如：允许修改该文件，但不要删除现有测试数据…"
            value={feedback}
            onChange={(e) => onFeedbackChange(e.target.value)}
            rows={2}
            className={`w-full text-[11px] p-1.5 rounded font-mono focus:outline-none border ${
              isDark
                ? 'bg-slate-950 border-slate-800 text-slate-200 placeholder-slate-600 focus:border-amber-500/50'
                : 'bg-white border-amber-200 text-slate-800 placeholder-slate-400 focus:border-amber-400'
            }`}
          />
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          disabled={acting}
          onClick={async () => {
            setActing(true);
            try { await onApprove(); } finally { setActing(false); }
          }}
          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-medium text-xs flex items-center gap-1 shadow-xs cursor-pointer disabled:opacity-50"
        >
          {acting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          <span>批准放行 (Approve)</span>
        </button>
        <button
          type="button"
          disabled={acting}
          onClick={async () => {
            setActing(true);
            try { await onReject(); } finally { setActing(false); }
          }}
          className={`px-3 py-1.5 rounded font-medium text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50 border ${
            isDark
              ? 'bg-rose-950/40 hover:bg-rose-900/50 text-rose-300 border-rose-800'
              : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
          }`}
        >
          <XCircle className="w-3.5 h-3.5" />
          <span>阻断终止</span>
        </button>
      </div>
    </div>
  );
}
