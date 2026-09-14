import React from 'react';
import { Trash2, Clock, Terminal } from 'lucide-react';
import { CollectedItem } from '../../types';
import { confirmDialog, showToast } from '../feedback';

interface DatabaseTabProps {
  collected: CollectedItem[];
  onClearCollected: () => void;
}

export default function DatabaseTab({ collected, onClearCollected }: DatabaseTabProps) {
  return (
            <div className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-md font-display font-black uppercase text-slate-900">SQLite 已落库采集条目原始表</h3>
                  <p className="text-xs text-slate-500 mt-1 leading-normal">
                    这里是常驻后台定时轮询任务或数据抓取智能体直接写入关系 SQLite 数据库 items 表的最原始物理记录展示。
                  </p>
                </div>
                {collected.length > 0 && (
                  <button
                    onClick={onClearCollected}
                    className="flex items-center gap-2 border-2 border-slate-900 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold px-4 py-2 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4 text-rose-600" />
                    <span>清空物理已收录表</span>
                  </button>
                )}
              </div>

              {collected.length === 0 ? (
                <div className="text-center py-12 border-2 border-dashed border-slate-300 rounded-none bg-slate-50 text-slate-500 text-xs font-mono">
                  数据库表内尚无持久化存储的数据。请于上方开启“后台定时”调度探针或手动激活数据抓取测试！
                </div>
              ) : (
                <div className="space-y-4 max-h-[500px] overflow-y-auto custom-scrollbar">
                  {collected.map((item) => (
                    <div key={item.id} className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
                      <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
                        <span className="text-xs font-display font-black uppercase text-indigo-700">{item.source}</span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {new Date(item.timestamp).toLocaleString()}
                        </span>
                      </div>

                      <h4 className="text-sm font-bold text-slate-900 leading-snug pt-1">{item.title}</h4>
                      <p className="text-xs text-slate-600 leading-relaxed font-sans">{item.content}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* Log cleanup section */}
              <div className="mt-8 pt-6 border-t border-slate-200">
                <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-500" />
                  日志表清理
                </h4>
                <p className="text-xs text-slate-500 mb-3">手动清理历史运行日志，释放数据库空间。</p>
                <div className="flex flex-wrap gap-3">
                  <button
                    onClick={async () => {
                      const days = prompt('删除多少天前的日志？(例如: 7)', '30');
                      if (!days || isNaN(Number(days))) return;
                      if (!(await confirmDialog({ title: `删除 ${days} 天前的所有日志？`, message: '此操作不可撤销。', confirmText: '删除', danger: true }))) return;
                      try {
                        const res = await fetch('/api/logs/purge', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ olderThanDays: Number(days) })
                        });
                        const data = await res.json();
                        if (data.success) showToast(`已清理 ${data.deleted} 条日志`, 'success');
                        else showToast(`失败: ${data.error}`, 'error');
                      } catch (e: any) {
                        showToast(`清理失败：${e?.message || e}`, 'error');
                      }
                    }}
                    className="flex items-center gap-2 border-2 border-slate-900 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold px-4 py-2 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
                  >
                    <Clock className="w-4 h-4 text-amber-600" />
                    <span>按天数清理</span>
                  </button>
                  <button
                    onClick={async () => {
                      const runId = prompt('输入要清理的 Run ID:');
                      if (!runId) return;
                      if (!(await confirmDialog({ title: `确认删除 Run ${runId} 的所有日志？`, message: '此操作不可撤销。', confirmText: '删除', danger: true }))) return;
                      try {
                        const res = await fetch('/api/logs/purge', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ runId })
                        });
                        const data = await res.json();
                        if (data.success) showToast(`已清理 ${data.deleted} 条日志`, 'success');
                        else showToast(`失败: ${data.error}`, 'error');
                      } catch (e: any) {
                        showToast(`清理失败：${e?.message || e}`, 'error');
                      }
                    }}
                    className="flex items-center gap-2 border-2 border-slate-900 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold px-4 py-2 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
                  >
                    <Terminal className="w-4 h-4 text-indigo-600" />
                    <span>按 Run ID 清理</span>
                  </button>
                </div>
              </div>
            </div>
  );
}
