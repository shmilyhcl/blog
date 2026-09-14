import React, { useState } from 'react';

interface ProgressTabProps {
  /** Report sub-task progress up to the tab bar badge. */
  onProgress?: (summary: { total: number; completed: number }) => void;
}

export default function ProgressTab({ onProgress }: ProgressTabProps) {
  // Sub-task progress tracking
  const [selectedRunId, setSelectedRunId] = useState('');
  const [subTasks, setSubTasks] = useState<any[]>([]);
  const [subTaskProgress, setSubTaskProgress] = useState<{ total: number; completed: number; pending: number; failed: number }>({ total: 0, completed: 0, pending: 0, failed: 0 });
  const [todoList, setTodoList] = useState<any[]>([]);
  const [designDoc, setDesignDoc] = useState<{ content: string; path: string } | null>(null);
  const [acceptanceReport, setAcceptanceReport] = useState<{ content: string; path: string } | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  // Fetch sub-task progress for a given run
  const fetchSubTasks = async (runId: string) => {
    try {
      const [tasksRes, designRes, reportRes, todoRes] = await Promise.all([
        fetch(`/api/runs/${runId}/subtasks`),
        fetch(`/api/runs/${runId}/design`),
        fetch(`/api/runs/${runId}/acceptance-report`),
        fetch(`/api/agent/runs/${runId}/todo`)
      ]);
      if (tasksRes.ok) {
        const data = await tasksRes.json();
        setSubTasks(data.tasks || []);
        setSubTaskProgress(data.progress || { total: 0, completed: 0, pending: 0, failed: 0 });
        onProgress?.({ total: data.progress?.total || 0, completed: data.progress?.completed || 0 });
      }
      if (todoRes.ok) {
        const todoData = await todoRes.json();
        setTodoList(todoData.items || []);
      }
      if (designRes.ok) {
        const designData = await designRes.json();
        setDesignDoc(designData.design ? { content: designData.design, path: designData.path } : null);
      }
      if (reportRes.ok) {
        const reportData = await reportRes.json();
        setAcceptanceReport(reportData.report ? { content: reportData.report, path: reportData.path } : null);
      }
    } catch (e) {
      console.error('Failed fetching sub-tasks, design, or report', e);
    }
  };

  return (
            <div className="space-y-6">
              <div className="pb-4 border-b border-slate-200">
                <h3 className="text-md font-display font-black uppercase text-slate-900">大型项目进度追踪</h3>
                <p className="text-xs text-slate-500 mt-1 leading-normal">
                  查看任务的子任务分解状态、执行进度和完成情况。适用于多模块、多阶段的大型项目开发。
                </p>
              </div>

              {/* Run selector */}
              <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-5 space-y-4">
                <h4 className="text-xs font-display font-black uppercase text-slate-900">选择要查看的任务 Run ID</h4>
                <div className="flex gap-3">
                  <input
                    type="text"
                    placeholder="输入 Run ID（例如：ikc8v47）"
                    value={selectedRunId}
                    onChange={(e) => setSelectedRunId(e.target.value)}
                    className="flex-1 text-xs font-mono bg-white border-2 border-slate-900 rounded-none p-2 focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    onClick={() => selectedRunId && fetchSubTasks(selectedRunId)}
                    disabled={!selectedRunId}
                    className="px-4 py-2 text-xs font-display font-black uppercase tracking-wider bg-indigo-600 hover:bg-slate-900 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
                  >
                    加载进度
                  </button>
                </div>
              </div>

              {subTaskProgress.total > 0 && (
                <>
                  {/* Progress summary */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-slate-900">{subTaskProgress.total}</div>
                      <div className="text-[10px] text-slate-500 font-bold uppercase mt-1">总任务数</div>
                    </div>
                    <div className="bg-emerald-50 border-2 border-emerald-700 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-emerald-700">{subTaskProgress.completed}</div>
                      <div className="text-[10px] text-emerald-600 font-bold uppercase mt-1">已完成</div>
                    </div>
                    <div className="bg-amber-50 border-2 border-amber-700 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-amber-700">{subTaskProgress.pending}</div>
                      <div className="text-[10px] text-amber-600 font-bold uppercase mt-1">待执行</div>
                    </div>
                    <div className="bg-rose-50 border-2 border-rose-700 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-rose-700">{subTaskProgress.failed}</div>
                      <div className="text-[10px] text-rose-600 font-bold uppercase mt-1">已失败</div>
                    </div>
                  </div>

                  {/* To-Do List — Agent execution phases */}
                  {todoList.length > 0 && (
                    <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-5">
                      <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3">📋 Agent 执行阶段</h4>

                      {/* 图形化进度条 */}
                      {(() => {
                        const total = todoList.length;
                        const done = todoList.filter(i => i.status === 'done').length;
                        const inProgress = todoList.findIndex(i => i.status === 'in_progress');
                        const pct = Math.round((done / total) * 100);
                        return (
                          <div className="mb-4">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-[10px] font-bold uppercase text-slate-600">总体进度</span>
                              <span className="text-xs font-mono font-black text-slate-900">{done}/{total} 完成 ({pct}%)</span>
                            </div>
                            <div className="flex gap-1 h-4">
                              {todoList.map((item: any, idx: number) => {
                                const colors: Record<string, string> = {
                                  done: 'bg-emerald-500',
                                  in_progress: 'bg-blue-500 animate-pulse',
                                  pending: 'bg-slate-200',
                                  skipped: 'bg-amber-400',
                                };
                                const isActive = item.status === 'in_progress';
                                return (
                                  <div
                                    key={item.id}
                                    className={`flex-1 rounded-none transition-all ${colors[item.status] || colors.pending} ${isActive ? 'ring-2 ring-blue-300' : ''}`}
                                    title={`${item.title} — ${item.status}`}
                                  />
                                );
                              })}
                            </div>
                            {inProgress >= 0 && (
                              <div className="mt-1 text-[10px] font-mono text-blue-600 font-bold">
                                ▶ 当前: {todoList[inProgress].title}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* 阶段列表 */}
                      <div className="space-y-2">
                        {todoList.map((item: any) => {
                          const statusColors: Record<string, string> = {
                            done: 'bg-emerald-100 border-emerald-500 text-emerald-700',
                            in_progress: 'bg-blue-100 border-blue-500 text-blue-700',
                            pending: 'bg-slate-100 border-slate-300 text-slate-500',
                            skipped: 'bg-amber-100 border-amber-500 text-amber-700',
                          };
                          const statusEmoji: Record<string, string> = {
                            done: '✅', in_progress: '🔄', pending: '⏳', skipped: '⏭️',
                          };
                          return (
                            <div key={item.id} className={`flex items-center gap-3 px-3 py-2 border-l-4 rounded-none ${statusColors[item.status] || statusColors.pending}`}>
                              <span className="text-sm">{statusEmoji[item.status] || '⏳'}</span>
                              <span className="text-xs font-mono flex-1">{item.title}</span>
                              <span className="text-[10px] font-bold uppercase">{item.status.replace('_', ' ')}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Progress bar */}
                  <div className="bg-white border-2 border-slate-900 rounded-none p-4">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-slate-700">总体进度</span>
                      <span className="text-xs font-bold text-indigo-700">
                        {subTaskProgress.total > 0 ? Math.round((subTaskProgress.completed / subTaskProgress.total) * 100) : 0}%
                      </span>
                    </div>
                    <div className="w-full bg-slate-100 border-2 border-slate-900 h-4">
                      <div
                        className="bg-indigo-600 h-full transition-all"
                        style={{ width: `${subTaskProgress.total > 0 ? (subTaskProgress.completed / subTaskProgress.total) * 100 : 0}%` }}
                      />
                    </div>
                  </div>

                  {/* Design Document */}
                  {designDoc && (
                    <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-3">
                      <h4 className="text-xs font-display font-black uppercase text-slate-900 flex items-center gap-2">
                        📐 架构设计文档 <span className="text-[10px] text-slate-400 font-mono font-normal">{designDoc.path}</span>
                      </h4>
                      <div className="bg-slate-50 border border-slate-200 rounded-none p-4 max-h-96 overflow-y-auto">
                        <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap leading-relaxed">{designDoc.content.slice(0, 3000)}{designDoc.content.length > 3000 ? '...' : ''}</pre>
                      </div>
                    </div>
                  )}

                  {/* Acceptance Report */}
                  {acceptanceReport && (
                    <div className="bg-white border-2 border-emerald-900 rounded-none p-5 space-y-3">
                      <h4 className="text-xs font-display font-black uppercase text-emerald-900 flex items-center justify-between">
                        <span className="flex items-center gap-2">
                          ✅ 验收报告 <span className="text-[10px] text-emerald-600 font-mono font-normal">{acceptanceReport.path}</span>
                        </span>
                        <a
                          href={`/api/runs/${selectedRunId}/acceptance-report/export`}
                          download
                          className="px-2 py-0.5 text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-none border border-emerald-700 cursor-pointer transition-all no-underline"
                        >
                          📥 导出 Markdown
                        </a>
                      </h4>
                      <div className="bg-emerald-50 border border-emerald-200 rounded-none p-4 max-h-[500px] overflow-y-auto">
                        <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap leading-relaxed">{acceptanceReport.content.slice(0, 5000)}{acceptanceReport.content.length > 5000 ? '...' : ''}</pre>
                      </div>
                    </div>
                  )}

                  {/* Sub-task list */}
                  <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-3">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900">子任务列表</h4>
                    {subTasks.map((task) => {
                      const isExpanded = expandedTaskId === task.id;
                      return (
                        <div key={task.id}>
                          <div
                            onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}
                            className={`border-2 rounded-none p-3 flex items-start justify-between cursor-pointer transition-all ${
                              task.status === 'completed' ? 'bg-emerald-50 border-emerald-300 hover:border-emerald-500' :
                              task.status === 'in_progress' ? 'bg-blue-50 border-blue-300 hover:border-blue-500 animate-pulse-slow' :
                              task.status === 'failed' ? 'bg-rose-50 border-rose-300 hover:border-rose-500' :
                              'bg-white border-slate-200 hover:border-slate-400'
                            }`}
                          >
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-slate-400 font-mono">#{task.orderIndex + 1}</span>
                                <span className="text-xs font-black text-slate-900">{task.title}</span>
                                {task.status === 'in_progress' && (
                                  <span className="text-[9px] bg-blue-600 text-white px-1.5 py-0.5 font-bold">Agent 执行中</span>
                                )}
                              </div>
                              {task.dependsOn && (
                                <span className="text-[10px] text-amber-600 block mt-0.5">依赖: {task.dependsOn}</span>
                              )}
                            </div>
                            <span className={`px-2 py-0.5 text-[9px] uppercase font-bold border-2 ${
                              task.status === 'completed' ? 'bg-emerald-100 text-emerald-800 border-emerald-500' :
                              task.status === 'in_progress' ? 'bg-blue-100 text-blue-800 border-blue-500' :
                              task.status === 'failed' ? 'bg-rose-100 text-rose-800 border-rose-500' :
                              'bg-slate-100 text-slate-500 border-slate-300'
                            }`}>
                              {task.status === 'in_progress' ? '执行中' : task.status === 'completed' ? '已完成' : task.status === 'failed' ? '失败' : '待执行'}
                            </span>
                          </div>

                          {/* Expanded task details */}
                          {isExpanded && (
                            <div className="ml-6 mt-1 mb-2 bg-slate-50 border border-slate-200 rounded-none p-3 space-y-1.5">
                              <div className="text-[11px] text-slate-600">
                                <span className="font-bold text-slate-800">描述:</span> {task.description || '无'}
                              </div>
                              {task.output && (
                                <div className="text-[11px] text-slate-600">
                                  <span className="font-bold text-slate-800">输出:</span> {task.output.slice(0, 200)}{task.output.length > 200 ? '...' : ''}
                                </div>
                              )}
                              <div className="text-[10px] text-slate-400 font-mono">
                                更新: {new Date(task.updatedAt).toLocaleString()} | ID: {task.id}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {subTaskProgress.total === 0 && selectedRunId && (
                <div className="bg-amber-50 border-2 border-amber-300 rounded-none p-8 text-center">
                  <p className="text-sm font-bold text-amber-800">该任务暂无子任务分解</p>
                  <p className="text-xs text-amber-600 mt-2">大型项目的子任务分解功能将在 Phase 3 中实现</p>
                </div>
              )}

            </div>
  );
}
