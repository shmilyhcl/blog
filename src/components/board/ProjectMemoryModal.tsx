import React, { useState, useEffect, useCallback } from 'react';
import { X, Brain, RefreshCw, Save, Scissors, BookOpen, FileText, Wrench } from 'lucide-react';
import type { Board } from '../../types';
import { showToast, confirmDialog } from '../feedback';

interface MemoryData {
  workingDir: string;
  user: string;
  decisions: string;
  lessons: string;
  decisionsCount: number;
  lessonsCount: number;
  skills: string[];
}

interface Props {
  board: Board;
  onClose: () => void;
}

export default function ProjectMemoryModal({ board, onClose }: Props) {
  const [data, setData] = useState<MemoryData | null>(null);
  const [userDraft, setUserDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingUser, setSavingUser] = useState(false);
  const [consolidating, setConsolidating] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/boards/${board.id}/memory`);
      const d = await r.json();
      if (r.ok && d.ok) {
        setData(d);
        setUserDraft(d.user || '');
      } else {
        showToast(d.error || '读取项目记忆失败', 'error');
      }
    } catch (e: any) {
      showToast(`读取失败: ${e?.message || e}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [board.id]);

  useEffect(() => { void load(); }, [load]);

  const saveUserMemory = async () => {
    setSavingUser(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/memory/user`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: userDraft }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '保存失败');
      showToast('✅ 全局记忆已保存——将注入所有派发与拆解 prompt 的最前缀', 'success');
    } catch (e: any) {
      showToast(`保存失败: ${e?.message || e}`, 'error');
    } finally {
      setSavingUser(false);
    }
  };

  const consolidate = async () => {
    const ok = await confirmDialog({
      title: '整理项目账本',
      message: 'AI 将合并重复/高相似条目、让被推翻的旧决策退役（保留最终决策并注明取代来源）。整理前自动留 .bak 备份；绝不新增内容。',
      confirmText: '开始整理',
    });
    if (!ok) return;
    setConsolidating(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/memory/consolidate`, { method: 'POST' });
      const d = await r.json();
      if (d.ok) {
        showToast(`整理完成：教训 ${d.lessonsBefore}→${d.lessonsAfter} 条，决策 ${d.decisionsBefore}→${d.decisionsAfter} 条（原文件已留 .bak）`, 'success');
        await load();
      } else {
        showToast(d.error || '整理未成功（账本保持原样）', 'info');
      }
    } catch (e: any) {
      showToast(`整理失败: ${e?.message || e}`, 'error');
    } finally {
      setConsolidating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-emerald-50/70 via-white to-sky-50/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs">
              <Brain className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                项目记忆
                <span className="text-[11px] font-medium px-2 py-0.5 ml-2 rounded-full bg-emerald-100 text-emerald-700">{board.title}</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">三层记忆的查看与治理：账本由结算自动提炼追加（去重），整理为手动操作</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => void load()} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer" title="刷新">
              <RefreshCw className="w-4 h-4" />
            </button>
            <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="text-center py-10 text-slate-400 text-sm">正在加载项目记忆…</div>
          ) : !data ? (
            <div className="text-center py-10 text-slate-400 text-sm">加载失败，请关闭后重试</div>
          ) : (
            <>
              {/* L3 全局记忆 */}
              <section className="border border-slate-200 rounded-xl p-3.5 space-y-2 bg-white">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-indigo-600" /> L3 全局记忆（memory_user_md，跨项目生效）
                  </h3>
                  <button
                    type="button"
                    onClick={() => void saveUserMemory()}
                    disabled={savingUser || userDraft === data.user}
                    className="text-[11px] px-2.5 py-1 rounded-lg border border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer flex items-center gap-1 font-medium"
                  >
                    <Save className="w-3 h-3" /> {savingUser ? '保存中…' : '保存'}
                  </button>
                </div>
                <p className="text-[10px] text-slate-500">你的铁律与偏好，注入所有派发与拆解 prompt 的最前缀稳定段。例：「不做平台化」「PR 必须先过 CI」「周一不派发大任务」。</p>
                <textarea
                  value={userDraft}
                  onChange={e => setUserDraft(e.target.value)}
                  rows={4}
                  placeholder="每行一条铁律/偏好…"
                  className="w-full text-xs font-mono border border-slate-300 rounded-lg px-2.5 py-2 bg-slate-50 focus:bg-white focus:border-indigo-400 outline-none"
                />
              </section>

              {/* L2 账本 */}
              <section className="border border-slate-200 rounded-xl p-3.5 space-y-2 bg-white">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5 text-emerald-600" /> L2 项目账本（结算自动提炼，追加前自动去重）
                  </h3>
                  <div className="flex items-center gap-2">
                    {(data.decisionsCount > 0 || data.lessonsCount > 0) && (
                      <button
                        type="button"
                        onClick={() => void consolidate()}
                        disabled={consolidating}
                        className="text-[11px] px-2.5 py-1 rounded-lg border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 cursor-pointer flex items-center gap-1 font-medium"
                        title="AI 合并重复条目、退役被推翻的决策（先留 .bak 备份，绝不新增内容）"
                      >
                        <Scissors className="w-3 h-3" /> {consolidating ? '整理中…' : '整理账本'}
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <p className="text-[11px] font-semibold text-slate-600 mb-1">决策账本 DECISIONS（{data.decisionsCount} 条）</p>
                    <pre className="text-[10px] font-mono bg-slate-900 text-slate-100 rounded-lg p-2.5 max-h-48 overflow-auto whitespace-pre-wrap">{data.decisions || '（暂无——结算提炼后自动追加）'}</pre>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold text-slate-600 mb-1">踩坑账本 LESSONS（{data.lessonsCount} 条）</p>
                    <pre className="text-[10px] font-mono bg-slate-900 text-slate-100 rounded-lg p-2.5 max-h-48 overflow-auto whitespace-pre-wrap">{data.lessons || '（暂无——结算提炼后自动追加）'}</pre>
                  </div>
                </div>
              </section>

              {/* SOP + L1 说明 */}
              <section className="border border-slate-200 rounded-xl p-3.5 space-y-2 bg-white">
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-purple-600" /> 已沉淀 SOP（经验习得，{data.skills.length} 个）
                </h3>
                {data.skills.length === 0 ? (
                  <p className="text-[11px] text-slate-400">暂无——验收通过的轮次若流程可复用，会自动沉淀到 memory/skills/。</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {data.skills.map(s => (
                      <span key={s} className="text-[11px] px-2 py-0.5 rounded-md border border-purple-200 bg-purple-50 text-purple-700">{s}</span>
                    ))}
                  </div>
                )}
                <p className="text-[10px] text-slate-400 pt-1 border-t border-slate-100">
                  L1 任务记忆（task-context.md）由 Worker 在卡分支维护，结算时若缺失会由系统自动补齐——在分支上，不在此展示。工作目录：{data.workingDir || '（项目未配置 working_dir，账本功能待配置后生效）'}
                </p>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
