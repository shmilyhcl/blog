import React, { useState, useEffect } from 'react';
import { BarChart3, Zap } from 'lucide-react';

interface MetricsTabProps {
  /** Report loaded metrics up to the tab bar cost badge. */
  onMetrics?: (metrics: { totalCostUsd?: number } | null) => void;
}

export default function MetricsTab({ onMetrics }: MetricsTabProps) {
  const [agentMetrics, setAgentMetrics] = useState<any>(null);
  const [poolStatus, setPoolStatus] = useState<any[]>([]);

  const fetchMetrics = async () => {
    try {
      const res = await fetch('/api/metrics');
      if (res.ok) {
        const data = await res.json();
        setAgentMetrics(data.agent || {});
        setPoolStatus(data.pool || []);
        onMetrics?.(data.agent || {});
      }
    } catch (e) {
      console.error('Failed fetching metrics', e);
    }
  };

  useEffect(() => {
    fetchMetrics();
  }, []);

  return (
            <div className="space-y-6">
              <div className="flex items-center gap-3 mb-6">
                <BarChart3 className="w-5 h-5 text-amber-600" />
                <h3 className="text-lg font-display font-black uppercase text-slate-900">系统指标仪表盘</h3>
              </div>

              {!agentMetrics && (
                <div className="text-center py-8 text-slate-500 text-sm">
                  点击 <button onClick={fetchMetrics} className="px-2 py-0.5 bg-amber-100 border border-amber-300 font-bold hover:bg-amber-200 cursor-pointer">刷新指标</button> 加载数据
                </div>
              )}

              {agentMetrics && (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                      <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">API 调用次数</div>
                      <div className="text-3xl font-mono font-black text-slate-900 mt-1">{agentMetrics.totalApiCalls?.toLocaleString()}</div>
                    </div>
                    <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                      <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">Token 消耗</div>
                      <div className="text-3xl font-mono font-black text-slate-900 mt-1">{agentMetrics.totalTokensConsumed?.toLocaleString()}</div>
                    </div>
                    <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                      <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">累计花费 (USD)</div>
                      <div className="text-3xl font-mono font-black text-emerald-600 mt-1">${agentMetrics.totalCostUsd?.toFixed(4)}</div>
                    </div>
                    <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                      <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">成功率</div>
                      <div className="text-3xl font-mono font-black text-slate-900 mt-1">
                        {(() => { const t = (agentMetrics.successfulRuns||0)+(agentMetrics.failedRuns||0); return t>0?`${((agentMetrics.successfulRuns/t)*100).toFixed(1)}%`:'N/A'; })()}
                      </div>
                    </div>
                  </div>

                  <div className="bg-white border-2 border-slate-900 rounded-none p-5 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3 flex items-center gap-2">
                      <Zap className="w-4 h-4 text-indigo-600" /> Claude 连接池状态
                    </h4>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs font-mono mb-4">
                      <div className="bg-emerald-50 border border-emerald-200 p-2">
                        <div className="text-emerald-600 font-bold">Pool Hits</div>
                        <div className="text-lg font-black text-emerald-700">{agentMetrics.connectionPoolHits || 0}</div>
                      </div>
                      <div className="bg-rose-50 border border-rose-200 p-2">
                        <div className="text-rose-600 font-bold">Pool Misses</div>
                        <div className="text-lg font-black text-rose-700">{agentMetrics.connectionPoolMisses || 0}</div>
                      </div>
                      <div className="bg-blue-50 border border-blue-200 p-2">
                        <div className="text-blue-600 font-bold">平均耗时/轮</div>
                        <div className="text-lg font-black text-blue-700">{agentMetrics.avgRoundDurationMs || 0}ms</div>
                      </div>
                    </div>
                    {poolStatus.length > 0 ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs font-mono border-collapse">
                          <thead><tr className="bg-slate-100">
                            <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">Run ID</th>
                            <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">状态</th>
                            <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">Session ID</th>
                            <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">最后活跃</th>
                          </tr></thead>
                          <tbody>
                            {poolStatus.map((c: any, i: number) => (
                              <tr key={i} className={c.state === 'busy' ? 'bg-amber-50' : c.state === 'dead' ? 'bg-rose-50' : 'bg-white'}>
                                <td className="border border-slate-300 px-3 py-1 truncate max-w-[120px]">{c.runId}</td>
                                <td className="border border-slate-300 px-3 py-1">
                                  <span className={`px-1.5 py-0.5 font-bold ${c.state === 'idle' ? 'bg-emerald-100 text-emerald-700' : c.state === 'busy' ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'}`}>{c.state}</span>
                                </td>
                                <td className="border border-slate-300 px-3 py-1 truncate max-w-[200px]">{c.sessionId || '-'}</td>
                                <td className="border border-slate-300 px-3 py-1">{c.lastUsed ? new Date(c.lastUsed).toLocaleTimeString() : '-'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="text-center py-4 text-slate-400 text-sm">当前无活跃连接</div>
                    )}
                  </div>

                  <div className="bg-white border-2 border-slate-900 rounded-none p-5 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3">运行统计</h4>
                    <div className="flex items-center gap-6">
                      <div className="flex items-center gap-2">
                        <div className="w-4 h-4 bg-emerald-500" />
                        <span className="text-sm font-bold">成功: {agentMetrics.successfulRuns || 0}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="w-4 h-4 bg-rose-500" />
                        <span className="text-sm font-bold">失败: {agentMetrics.failedRuns || 0}</span>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
  );
}
