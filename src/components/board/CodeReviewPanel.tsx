import React, { useState } from 'react';
import {
  ShieldCheck, AlertTriangle, AlertCircle, Info, Sparkles,
  CheckCircle2, PlusCircle, Check, RotateCw, FileCode, ChevronDown, ChevronRight, Send
} from 'lucide-react';
import { showToast } from '../feedback';

export type ReviewSeverity = 'blocker' | 'warning' | 'suggestion';

export interface CodeReviewIssue {
  id: string;
  severity: ReviewSeverity;
  file: string;
  line?: number;
  title: string;
  description: string;
  suggestion?: string;
  adopted?: boolean;
}

export interface CodeReviewReport {
  id: string;
  boardId: string;
  cardId?: string;
  passed: boolean;
  score: number;
  summary: string;
  totalIssues: number;
  blockersCount: number;
  warningsCount: number;
  suggestionsCount: number;
  issues: CodeReviewIssue[];
  filesReviewed: string[];
  diffSnippet: string;
  reviewedAt: string;
}

interface Props {
  boardId: string;
  cardId?: string;
  report: CodeReviewReport | null;
  onRefreshReview: () => Promise<void>;
  isReviewing?: boolean;
  onIssueAdopted?: () => void;
  onSendIssuesToAgent?: (issues: CodeReviewIssue[]) => Promise<void> | void;
}

export default function CodeReviewPanel({
  boardId,
  cardId,
  report,
  onRefreshReview,
  isReviewing = false,
  onIssueAdopted,
  onSendIssuesToAgent,
}: Props) {
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [sendingToAgent, setSendingToAgent] = useState(false);
  const [expandedIssueIds, setExpandedIssueIds] = useState<Set<string>>(new Set());

  const toggleExpand = (id: string) => {
    setExpandedIssueIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAdopt = async (issue: CodeReviewIssue) => {
    if (!cardId) return;
    setAdoptingId(issue.id);
    try {
      const res = await fetch(`/api/boards/${boardId}/cards/${cardId}/code-review/adopt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueId: issue.id }),
      });
      const data = await res.json();
      if (data.ok) {
        issue.adopted = true;
        showToast('已采纳并加入卡片待办事项', 'success');
        onIssueAdopted?.();
      } else {
        showToast(`采纳失败: ${data.error}`, 'error');
      }
    } catch (e: any) {
      showToast(`采纳错误: ${e.message}`, 'error');
    } finally {
      setAdoptingId(null);
    }
  };

  if (!report && !isReviewing) {
    return (
      <div className="p-6 border border-dashed border-slate-200 rounded-xl bg-slate-50/60 text-center space-y-3">
        <div className="w-10 h-10 mx-auto rounded-full bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
          <Sparkles className="w-5 h-5" />
        </div>
        <div>
          <h4 className="text-sm font-semibold text-slate-800">尚未进行 AI 代码审查</h4>
          <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
            由 AI 专家从安全漏洞、逻辑Bug、架构质量及单测覆盖 4 大维度对代码改动进行严格审查。
          </p>
        </div>
        <button
          onClick={onRefreshReview}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-lg shadow-sm transition-all cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>立即运行 AI 审查</span>
        </button>
      </div>
    );
  }

  if (isReviewing) {
    return (
      <div className="p-8 border border-slate-200 rounded-xl bg-indigo-50/30 flex flex-col items-center justify-center space-y-3">
        <RotateCw className="w-6 h-6 text-indigo-600 animate-spin" />
        <div className="text-center">
          <p className="text-xs font-semibold text-slate-800">AI 正在深度审查代码变更...</p>
          <p className="text-[11px] text-slate-500 mt-0.5">正在校验 SQL/命令注入、空指针异常、并发安全与测试覆盖</p>
        </div>
      </div>
    );
  }

  if (!report) return null;

  const score = report.score;
  const isHigh = score >= 80 && report.blockersCount === 0;
  const isMed = score >= 60 && report.blockersCount === 0;

  return (
    <div className="space-y-4">
      {/* Review Score & Overview Header Card */}
      <div className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
        isHigh
          ? 'bg-emerald-50/50 border-emerald-200 text-emerald-950'
          : isMed
          ? 'bg-amber-50/50 border-amber-200 text-amber-950'
          : 'bg-rose-50/50 border-rose-200 text-rose-950'
      }`}>
        <div className="flex items-start gap-3">
          <div className={`p-2.5 rounded-xl border ${
            isHigh
              ? 'bg-emerald-100/70 border-emerald-300 text-emerald-700'
              : isMed
              ? 'bg-amber-100/70 border-amber-300 text-amber-700'
              : 'bg-rose-100/70 border-rose-300 text-rose-700'
          }`}>
            {isHigh ? <ShieldCheck className="w-6 h-6" /> : <AlertTriangle className="w-6 h-6" />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xl font-display font-black tracking-tight">{score} 分</span>
              <span className={`text-xs px-2 py-0.5 font-medium rounded-full border ${
                isHigh
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                  : isMed
                  ? 'bg-amber-100 text-amber-800 border-amber-300'
                  : 'bg-rose-100 text-rose-800 border-rose-300'
              }`}>
                {isHigh ? '审查通过 (PASSED)' : '需要修复 (REVISE)'}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed max-w-xl">
              {report.summary}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:self-center flex-wrap">
          {onSendIssuesToAgent && report.issues.some((i) => i.severity !== 'suggestion') && (
            <button
              type="button"
              disabled={sendingToAgent}
              onClick={async () => {
                const targets = report.issues.filter((i) => i.severity !== 'suggestion');
                if (targets.length === 0) return;
                setSendingToAgent(true);
                try {
                  await onSendIssuesToAgent(targets);
                } finally {
                  setSendingToAgent(false);
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg shadow-sm transition-all cursor-pointer whitespace-nowrap"
              title="将所有阻断与警告问题打包写入卡片评论并打回 Agent 修正重派"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sendingToAgent ? '回派中...' : `回派阻断/警告 (${report.issues.filter((i) => i.severity !== 'suggestion').length})`}</span>
            </button>
          )}
          <button
            onClick={onRefreshReview}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg border border-slate-200 shadow-sm transition-all cursor-pointer whitespace-nowrap"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>重新审查</span>
          </button>
        </div>
      </div>

      {/* Metrics Counters Bar */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="p-2.5 bg-rose-50/60 border border-rose-100 rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs text-rose-700 font-medium">
            <AlertCircle className="w-3.5 h-3.5" />
            <span>严重阻断</span>
          </div>
          <span className="font-mono text-sm font-bold text-rose-800">{report.blockersCount}</span>
        </div>

        <div className="p-2.5 bg-amber-50/60 border border-amber-100 rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs text-amber-700 font-medium">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>警告隐患</span>
          </div>
          <span className="font-mono text-sm font-bold text-amber-800">{report.warningsCount}</span>
        </div>

        <div className="p-2.5 bg-blue-50/60 border border-blue-100 rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs text-blue-700 font-medium">
            <Info className="w-3.5 h-3.5" />
            <span>优化建议</span>
          </div>
          <span className="font-mono text-sm font-bold text-blue-800">{report.suggestionsCount}</span>
        </div>
      </div>

      {/* Issues List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-slate-500 font-medium px-1">
          <span>审查发现的事项 ({report.issues.length})</span>
          <span className="text-[11px] font-mono">
            已审查文件: {report.filesReviewed.length} 个
          </span>
        </div>

        {report.issues.length === 0 ? (
          <div className="p-4 border border-slate-200 rounded-lg bg-slate-50 text-center text-xs text-slate-500">
            🎉 太棒了，未发现任何代码缺陷或安全隐患！
          </div>
        ) : (
          report.issues.map((issue) => {
            const isExpanded = expandedIssueIds.has(issue.id);
            const isBlocker = issue.severity === 'blocker';
            const isWarning = issue.severity === 'warning';

            return (
              <div
                key={issue.id}
                className={`border rounded-xl transition-all overflow-hidden bg-white ${
                  isBlocker
                    ? 'border-rose-200 shadow-sm'
                    : isWarning
                    ? 'border-amber-200'
                    : 'border-slate-200'
                }`}
              >
                {/* Issue Header */}
                <div
                  onClick={() => toggleExpand(issue.id)}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 flex-shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 flex-shrink-0" />
                    )}

                    <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full uppercase flex-shrink-0 ${
                      isBlocker
                        ? 'bg-rose-100 text-rose-700 border border-rose-200 font-bold'
                        : isWarning
                        ? 'bg-amber-100 text-amber-700 border border-amber-200'
                        : 'bg-blue-100 text-blue-700 border border-blue-200'
                    }`}>
                      {isBlocker ? '阻断' : isWarning ? '警告' : '建议'}
                    </span>

                    <span className="font-semibold text-slate-800 text-xs truncate">
                      {issue.title}
                    </span>

                    <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1 flex-shrink-0">
                      <FileCode className="w-3 h-3" />
                      {issue.file}{issue.line ? `:${issue.line}` : ''}
                    </span>
                  </div>

                  {cardId && (
                    <div className="flex items-center gap-1.5 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                      {onSendIssuesToAgent && (
                        <button
                          type="button"
                          disabled={sendingToAgent}
                          onClick={async () => {
                            setSendingToAgent(true);
                            try {
                              await onSendIssuesToAgent([issue]);
                            } finally {
                              setSendingToAgent(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 text-xs px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg border border-rose-200 font-medium transition-colors cursor-pointer disabled:opacity-50"
                          title="将此条问题写入评论并打回 Agent 修正"
                        >
                          <Send className="w-3 h-3" />
                          <span>回派</span>
                        </button>
                      )}
                      {issue.adopted ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 font-medium">
                          <Check className="w-3 h-3" />
                          已加入待办
                        </span>
                      ) : (
                        <button
                          onClick={() => handleAdopt(issue)}
                          disabled={adoptingId === issue.id}
                          className="inline-flex items-center gap-1 text-xs px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg border border-indigo-200 font-medium transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <PlusCircle className="w-3.5 h-3.5" />
                          <span>采纳为待办</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Expanded Details */}
                {isExpanded && (
                  <div className="px-4 pb-3.5 pt-1 border-t border-slate-100 space-y-2.5 text-xs bg-slate-50/40">
                    <div>
                      <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block mb-1">
                        缺陷分析
                      </span>
                      <p className="text-slate-700 leading-relaxed whitespace-pre-wrap">
                        {issue.description}
                      </p>
                    </div>

                    {issue.suggestion && (
                      <div>
                        <span className="text-[11px] font-semibold text-indigo-600 uppercase tracking-wider block mb-1">
                          修复建议方案
                        </span>
                        <div className="bg-slate-900 text-slate-200 p-2.5 rounded-lg font-mono text-[11px] overflow-x-auto whitespace-pre-wrap leading-relaxed border border-slate-800">
                          {issue.suggestion}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
