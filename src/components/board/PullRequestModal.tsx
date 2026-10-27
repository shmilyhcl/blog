import { useState, useEffect } from 'react';
import { X, GitPullRequest, Copy, Check, ExternalLink, Loader2, RefreshCw, FileCode } from 'lucide-react';
import type { Board, Card } from '../../types';
import { showToast } from '../feedback';

interface Props {
  board: Board;
  card: Card;
  onClose: () => void;
}

interface PRData {
  prTitle: string;
  prBody: string;
  headBranch: string;
  baseBranch: string;
  compareUrl?: string;
  remoteUrl?: string;
  filesChanged: string[];
  /** Present when the request asked for real `gh pr create` creation */
  creation?: { attempted: boolean; created: boolean; prUrl?: string; error?: string };
}

export default function PullRequestModal({ board, card, onClose }: Props) {
  const [baseBranch, setBaseBranch] = useState('main');
  const [loading, setLoading] = useState(true);
  const [prData, setPrData] = useState<PRData | null>(null);
  const [editableTitle, setEditableTitle] = useState('');
  const [editableBody, setEditableBody] = useState('');
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedBody, setCopiedBody] = useState(false);
  const [creating, setCreating] = useState(false);

  const fetchPR = async (base = baseBranch, opts?: { create?: boolean }) => {
    if (opts?.create) setCreating(true); else setLoading(true);
    try {
      const res = await fetch(`/api/boards/${board.id}/cards/${card.id}/generate-pr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts?.create
          ? { baseBranch: base, create: true, title: editableTitle, body: editableBody }
          : { baseBranch: base }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (opts?.create) {
          // Keep the user-edited title/body — only merge the creation outcome.
          setPrData(prev => (prev ? { ...prev, creation: data.creation } : data));
          if (data.creation?.created) {
            showToast(data.creation.prUrl ? `PR 已创建：${data.creation.prUrl}` : 'PR 已创建', 'success');
          } else {
            showToast(data.creation?.error || 'gh 创建 PR 失败，可改用网页链接发起', 'error');
          }
        } else {
          setPrData(data);
          setEditableTitle(data.prTitle);
          setEditableBody(data.prBody);
        }
      } else {
        showToast(data.error || '生成 PR 内容失败', 'error');
      }
    } catch (e: any) {
      showToast(`网络异常: ${e?.message || e}`, 'error');
    } finally {
      setLoading(false);
      setCreating(false);
    }
  };

  useEffect(() => {
    void fetchPR();
  }, [board.id, card.id]);

  const handleCopyAll = async () => {
    if (!editableTitle && !editableBody) return;
    const fullText = `# ${editableTitle}\n\n${editableBody}`;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 2000);
      showToast('已复制完整 PR 文本至剪贴板', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  const handleCopyBody = async () => {
    if (!editableBody) return;
    try {
      await navigator.clipboard.writeText(editableBody);
      setCopiedBody(true);
      setTimeout(() => setCopiedBody(false), 2000);
      showToast('已复制 PR 正文 Markdown 至剪贴板', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-2xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-100 flex items-center justify-center text-indigo-600">
              <GitPullRequest className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-800 text-sm">生成 Pull / Merge Request</h3>
              <p className="text-[11px] text-slate-500">自动提取需求背景、完成清单与改动文件</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Base Branch & Controls */}
        <div className="px-5 py-2.5 bg-indigo-50/50 border-b border-indigo-100/70 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <span className="text-slate-600 font-medium">目标基线分支 (Base):</span>
            <input
              type="text"
              value={baseBranch}
              onChange={e => setBaseBranch(e.target.value)}
              className="px-2 py-0.5 border border-slate-300 rounded font-mono text-xs bg-white text-slate-800 w-28 focus:outline-indigo-500"
            />
            <button
              onClick={() => fetchPR(baseBranch)}
              disabled={loading}
              className="p-1 text-slate-500 hover:text-indigo-600 rounded hover:bg-slate-100"
              title="重新生成"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
          {prData?.headBranch && (
            <div className="text-[11px] text-slate-500">
              当前分支: <span className="font-mono text-indigo-700 font-semibold">{prData.headBranch}</span>
            </div>
          )}
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center text-slate-400 gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
              <span className="text-xs">正在分析分支变更与生成标准 PR 描述…</span>
            </div>
          ) : (
            <>
              {/* PR Title */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">PR 标题 (Title)</label>
                <input
                  type="text"
                  value={editableTitle}
                  onChange={e => setEditableTitle(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-mono font-medium text-slate-800 bg-white focus:outline-indigo-500 focus:border-indigo-500"
                />
              </div>

              {/* PR Body */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-slate-700">PR 详细描述 (Markdown Body)</label>
                  <button
                    onClick={handleCopyBody}
                    className="flex items-center gap-1 text-[11px] text-indigo-600 hover:text-indigo-800 font-medium"
                  >
                    {copiedBody ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedBody ? '已复制正文' : '复制正文'}</span>
                  </button>
                </div>
                <textarea
                  rows={10}
                  value={editableBody}
                  onChange={e => setEditableBody(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono text-slate-700 bg-slate-50 focus:bg-white focus:outline-indigo-500 focus:border-indigo-500 leading-relaxed resize-y"
                />
              </div>

              {/* Changed Files summary */}
              {prData?.filesChanged && prData.filesChanged.length > 0 && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-2">
                    <FileCode className="w-3.5 h-3.5 text-indigo-500" />
                    <span>改动文件清单 ({prData.filesChanged.length} 个文件)</span>
                  </div>
                  <div className="max-h-24 overflow-y-auto space-y-1 text-[11px] font-mono text-slate-600">
                    {prData.filesChanged.map(f => (
                      <div key={f} className="truncate">• {f}</div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500 min-w-0">
            {prData?.creation && !prData.creation.created ? (
              <span className="text-red-600 block truncate" title={prData.creation.error}>
                gh 创建失败：{prData.creation.error}
              </span>
            ) : null}
            <span className="block truncate">
              {prData?.remoteUrl ? `远端: ${prData.remoteUrl}` : '本地 Git 仓库'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleCopyAll}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-medium transition-colors"
            >
              {copiedAll ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedAll ? '已复制完整 PR' : '复制完整 PR'}</span>
            </button>

            {prData?.creation?.created && prData.creation.prUrl ? (
              <a
                href={prData.creation.prUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-medium transition-colors shadow-xs"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>查看已创建的 PR</span>
              </a>
            ) : (
              <>
                <button
                  onClick={() => fetchPR(baseBranch, { create: true })}
                  disabled={creating || loading || !prData}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-medium transition-colors"
                  title="在卡片工作目录用 gh pr create 直接创建（需已安装并登录 gh，分支已推送）"
                >
                  {creating
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <GitPullRequest className="w-3.5 h-3.5" />}
                  <span>{creating ? '创建中…' : 'gh 直接创建 PR'}</span>
                </button>
                {prData?.compareUrl ? (
                  <a
                    href={prData.compareUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 text-xs font-medium transition-colors shadow-xs"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>一键在远端发起 PR</span>
                  </a>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
