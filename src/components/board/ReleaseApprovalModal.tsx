import { useState } from 'react';
import { X, Rocket, CheckCircle2, ShieldCheck, Loader2, Send, FileCheck, CheckSquare, Square } from 'lucide-react';
import type { Board, Card } from '../../types';
import { showToast } from '../feedback';

interface Props {
  board: Board;
  cards: Card[];
  onClose: () => void;
}

export default function ReleaseApprovalModal({ board, cards, onClose }: Props) {
  // Candidate cards: done or review
  const candidateCards = cards.filter(c => c.status === 'done' || c.status === 'review');
  const [selectedIds, setSelectedIds] = useState<string[]>(candidateCards.map(c => c.id));
  const [version, setVersion] = useState(`v1.0.${Math.floor(Date.now() / 1000) % 1000}`);
  const [title, setTitle] = useState(`${new Date().toLocaleDateString()} 生产环境发版上线`);
  const [description, setDescription] = useState('本次发版包含已通过质量门禁与测试验收的研发需求。');
  const [applicant, setApplicant] = useState('研发团队');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<any | null>(null);

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === candidateCards.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(candidateCards.map(c => c.id));
    }
  };

  const handleLaunchApproval = async () => {
    if (!version.trim() || !title.trim()) {
      showToast('请填写版本号和审批单标题', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/boards/${board.id}/release-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: version.trim(),
          title: title.trim(),
          description: description.trim(),
          cardIds: selectedIds,
          applicant: applicant.trim(),
        }),
      });

      const data = await res.json();
      if (res.ok && data.ok) {
        setResult(data);
        showToast('发版审批单已成功发起！', 'success');
      } else {
        showToast(data.error || '发起发版审批失败', 'error');
      }
    } catch (e: any) {
      showToast(`请求失败: ${e?.message || e}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-purple-100 flex items-center justify-center text-purple-600">
              <Rocket className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-800 text-sm">发起飞书上线 / 发版审批流</h3>
              <p className="text-[11px] text-slate-500">汇总已交付卡片与代码提交，向飞书审批与发布群推送</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
          {result ? (
            <div className="space-y-3 py-2">
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-800 flex items-start gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold">{result.message}</div>
                  <div className="text-[11px] opacity-80">审批单编号: {result.approvalId} · 状态: {result.status}</div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">推送审批单摘要预览</label>
                <div className="p-3 bg-slate-900 text-slate-200 rounded-lg font-mono text-[11px] whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                  {result.summary}
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Version & Title */}
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">发版版本 (Tag)</label>
                  <input
                    type="text"
                    value={version}
                    onChange={e => setVersion(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono font-medium text-slate-800 focus:outline-purple-500"
                    placeholder="v1.0.0"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">发版审批标题</label>
                  <input
                    type="text"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-purple-500"
                  />
                </div>
              </div>

              {/* Description & Applicant */}
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">发版变更说明</label>
                  <input
                    type="text"
                    value={description}
                    onChange={e => setDescription(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-purple-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">提单申请人</label>
                  <input
                    type="text"
                    value={applicant}
                    onChange={e => setApplicant(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-purple-500"
                  />
                </div>
              </div>

              {/* Cards selection */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-700">
                    选择包含在本次发布的卡片需求 ({selectedIds.length}/{candidateCards.length})
                  </label>
                  <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="text-[11px] text-purple-600 hover:text-purple-800 font-medium"
                  >
                    {selectedIds.length === candidateCards.length ? '取消全选' : '全选候选卡片'}
                  </button>
                </div>

                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-48 overflow-y-auto bg-slate-50/50">
                  {candidateCards.length === 0 ? (
                    <div className="py-6 text-center text-slate-400 italic">
                      当前项目暂无已进入 Done 或 Review 的卡片
                    </div>
                  ) : (
                    candidateCards.map(c => {
                      const selected = selectedIds.includes(c.id);
                      return (
                        <div
                          key={c.id}
                          onClick={() => toggleSelect(c.id)}
                          className={`p-2 flex items-center gap-2 cursor-pointer transition-colors ${
                            selected ? 'bg-purple-50/50 text-purple-950 font-medium' : 'text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {selected ? (
                            <CheckSquare className="w-3.5 h-3.5 text-purple-600 flex-shrink-0" />
                          ) : (
                            <Square className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                          )}
                          <span className="flex-1 truncate text-xs">{c.title}</span>
                          <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                            c.status === 'done' ? 'bg-emerald-100 text-emerald-800' : 'bg-teal-100 text-teal-800'
                          }`}>
                            {c.status}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="text-[11px] text-slate-500">
            {board.working_dir ? `目录: ${board.working_dir.split('/').filter(Boolean).pop()}` : '本地项目'}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-medium transition-colors"
            >
              {result ? '关闭' : '取消'}
            </button>
            {!result && (
              <button
                onClick={handleLaunchApproval}
                disabled={submitting || selectedIds.length === 0}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-700 text-xs font-medium disabled:opacity-50 transition-colors shadow-xs"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Rocket className="w-3.5 h-3.5" />}
                <span>{submitting ? '提单中…' : '发起发版审批'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
