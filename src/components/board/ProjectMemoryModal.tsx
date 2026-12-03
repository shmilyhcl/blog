import React, { useState, useEffect, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X, Brain, RefreshCw, Save, Scissors, BookOpen, FileText, Wrench, Sparkles, Plus, ChevronDown, ChevronRight, Download, Cpu } from 'lucide-react';
import type { Board } from '../../types';
import { showToast, confirmDialog } from '../feedback';

interface KnowledgeDocItem {
  name: string;
  source: 'ai-knowledge' | 'docs';
  preview: string;
}

interface MemoryData {
  workingDir: string;
  user: string;
  decisions: string;
  lessons: string;
  decisionsCount: number;
  lessonsCount: number;
  skills: string[];
  knowledgeDocs?: KnowledgeDocItem[];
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
  const [bootstrapping, setBootstrapping] = useState(false);
  const [deepAnalyzing, setDeepAnalyzing] = useState(false);
  const [decisionDraft, setDecisionDraft] = useState('');
  const [lessonDraft, setLessonDraft] = useState('');
  const [addingEntry, setAddingEntry] = useState<'decision' | 'lesson' | null>(null);
  const [expandedDocName, setExpandedDocName] = useState<string | null>(null);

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

  const bootstrapDocs = async () => {
    setBootstrapping(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/memory/bootstrap`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '生成失败');
      showToast('✅ 已生成/同步 .knowledge 设计、实现与流程文档，并初始化项目记忆', 'success');
      await load();
    } catch (e: any) {
      showToast(`生成失败: ${e?.message || e}`, 'error');
    } finally {
      setBootstrapping(false);
    }
  };

  const deepAnalyzeProject = async () => {
    const ok = await confirmDialog({
      title: 'AI 深度分析项目上下文',
      message: '将优先选用「架构师 (architect)」角色节点/模型阅读当前仓库结构、核心源码与已有文档，生成深度架构与业务流程文档（.knowledge/architecture.md 与 workflows.md）。',
      confirmText: '开始深度分析',
    });
    if (!ok) return;
    setDeepAnalyzing(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/memory/deep-analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.reason || d.error || '深度分析失败');
      showToast(`✅ 已由 ${d.analyst || '架构分析 Agent'} 完成项目深度分析`, 'success');
      await load();
    } catch (e: any) {
      showToast(`深度分析失败: ${e?.message || e}`, 'error');
    } finally {
      setDeepAnalyzing(false);
    }
  };

  const addLedgerEntry = async (type: 'decision' | 'lesson') => {
    const text = (type === 'decision' ? decisionDraft : lessonDraft).trim();
    if (!text) return;
    setAddingEntry(type);
    try {
      const r = await fetch(`/api/boards/${board.id}/memory/entry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, text }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '写入失败');
      if (type === 'decision') setDecisionDraft('');
      else setLessonDraft('');
      showToast(type === 'decision' ? '已记录决策' : '已记录踩坑教训', 'success');
      await load();
    } catch (e: any) {
      showToast(`写入失败: ${e?.message || e}`, 'error');
    } finally {
      setAddingEntry(null);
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
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => void bootstrapDocs()}
              disabled={bootstrapping}
              className="text-[11px] px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 font-medium flex items-center gap-1 cursor-pointer"
              title="扫描当前工作目录，自动生成/同步 .knowledge（架构、实现方案、基础流程）并初始化决策账本"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{bootstrapping ? '同步中…' : '快速同步文档'}</span>
            </button>
            <button
              type="button"
              onClick={() => void deepAnalyzeProject()}
              disabled={deepAnalyzing}
              className="text-[11px] px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 font-medium flex items-center gap-1 cursor-pointer"
              title="调用擅长架构分析的 Agent/模型深度阅读仓库代码，生成高质量架构与流程上下文"
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>{deepAnalyzing ? '分析中…' : 'AI 深度分析'}</span>
            </button>
            <a
              href={`/api/boards/${board.id}/memory/export`}
              download
              className="text-[11px] px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium flex items-center gap-1 cursor-pointer"
              title="将三层记忆、.knowledge 设计文档与任务归档导出为完整 Markdown 手册"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出 .md</span>
            </a>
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
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-600">决策账本 DECISIONS（{data.decisionsCount} 条）</p>
                    <pre className="text-[10px] font-mono bg-slate-900 text-slate-100 rounded-lg p-2.5 max-h-48 overflow-auto whitespace-pre-wrap">{data.decisions || '（暂无——点击右上角「生成/同步设计文档」或下方手动记一条）'}</pre>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={decisionDraft}
                        onChange={e => setDecisionDraft(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && void addLedgerEntry('decision')}
                        placeholder="手动补充一条架构/技术决策…"
                        className="flex-1 text-[11px] border border-slate-300 rounded-lg px-2 py-1 bg-slate-50 focus:bg-white focus:border-emerald-400 outline-none"
                      />
                      <button
                        type="button"
                        disabled={!decisionDraft.trim() || addingEntry === 'decision'}
                        onClick={() => void addLedgerEntry('decision')}
                        className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[11px] font-medium flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> 记一条
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-600">踩坑账本 LESSONS（{data.lessonsCount} 条）</p>
                    <pre className="text-[10px] font-mono bg-slate-900 text-slate-100 rounded-lg p-2.5 max-h-48 overflow-auto whitespace-pre-wrap">{data.lessons || '（暂无——结算提炼后自动追加或手动记一条）'}</pre>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={lessonDraft}
                        onChange={e => setLessonDraft(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && void addLedgerEntry('lesson')}
                        placeholder="手动补充一条踩坑/避雷教训…"
                        className="flex-1 text-[11px] border border-slate-300 rounded-lg px-2 py-1 bg-slate-50 focus:bg-white focus:border-emerald-400 outline-none"
                      />
                      <button
                        type="button"
                        disabled={!lessonDraft.trim() || addingEntry === 'lesson'}
                        onClick={() => void addLedgerEntry('lesson')}
                        className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[11px] font-medium flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> 记一条
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              {/* 项目设计、实现与基础流程文档（.ai-knowledge & docs） */}
              <section className="border border-slate-200 rounded-xl p-3.5 space-y-2 bg-white">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-sky-600" /> 项目设计、实现与基础流程文档（{data.knowledgeDocs?.length || 0} 篇，派发时自动注入）
                  </h3>
                </div>
                {!data.knowledgeDocs || data.knowledgeDocs.length === 0 ? (
                  <p className="text-[11px] text-slate-400">
                    暂无本地设计文档——点击右上角「生成/同步设计文档」即可自动生成 <code>.knowledge/README.md</code>、<code>architecture.md</code>、<code>workflows.md</code>，后续新任务派发会自动带上。
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {data.knowledgeDocs.map(doc => {
                      const expanded = expandedDocName === doc.name;
                      return (
                        <div key={doc.name} className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50/50">
                          <button
                            type="button"
                            onClick={() => setExpandedDocName(expanded ? null : doc.name)}
                            className="w-full px-3 py-1.5 flex items-center justify-between text-left hover:bg-slate-100/70 transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2 text-[11px] font-mono font-medium text-slate-700">
                              {expanded ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                              <span>{doc.name}</span>
                              <span className={`text-[9px] px-1.5 py-0.2 rounded-full ${
                                doc.source === 'ai-knowledge' ? 'bg-sky-100 text-sky-700' : 'bg-slate-200 text-slate-600'
                              }`}>
                                {doc.source === 'ai-knowledge' ? '自动注入' : '仓库文档'}
                              </span>
                            </span>
                          </button>
                          {expanded && (
                            <div className="px-4 py-3 text-xs bg-white max-h-64 overflow-auto border-t border-slate-200 prose max-w-none">
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                {doc.preview}
                              </ReactMarkdown>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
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
