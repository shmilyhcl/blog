import React, { useState, useEffect, useCallback } from 'react';
import {
  X, Server, Laptop, CheckCircle2, Cpu, ArrowUpRight, Sparkles, ShieldAlert
} from 'lucide-react';
import type { AgentRole, Board } from '../../types';
import { ROLE_META, type AgentNodeWithQuota } from './fleetMeta';
import { showToast } from '../feedback';

interface Props {
  board: Board;
  onClose: () => void;
  onUpdateBoard: (patch: Partial<Board>) => Promise<void>;
}

const PROJECT_ROLES: AgentRole[] = ['frontend', 'backend', 'qa', 'deploy', 'architect'];

export default function BoardAgentBindingModal({ board, onClose, onUpdateBoard }: Props) {
  const [nodes, setNodes] = useState<AgentNodeWithQuota[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Project-level enabled node IDs (empty = all published online nodes are allowed)
  const [enabledNodeIds, setEnabledNodeIds] = useState<string[]>(() =>
    Array.isArray(board.enabled_node_ids) ? board.enabled_node_ids : []
  );

  // Project-level role -> node_id bindings
  const [roleBindings, setRoleBindings] = useState<Partial<Record<AgentRole, string>>>(() =>
    board.role_node_bindings && typeof board.role_node_bindings === 'object'
      ? { ...board.role_node_bindings }
      : {}
  );

  const loadPublishedNodes = useCallback(async () => {
    try {
      const r = await fetch('/api/agent-nodes');
      if (r.ok) {
        const d = await r.json();
        const list: AgentNodeWithQuota[] = Array.isArray(d.nodes) ? d.nodes : [];
        // Only show published (non-disabled) nodes for project consumption
        setNodes(list.filter(n => n.status !== 'disabled'));
      }
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPublishedNodes();
  }, [loadPublishedNodes]);

  const isNodeEnabled = (nodeId: string) => {
    if (enabledNodeIds.length === 0) return true; // Default: all published nodes enabled
    return enabledNodeIds.includes(nodeId);
  };

  const toggleNodeForProject = (nodeId: string) => {
    setEnabledNodeIds(prev => {
      // If currently in "all enabled (empty)" mode, initialize with all except clicked
      const currentList = prev.length === 0 ? nodes.map(n => n.id) : prev;
      const exists = currentList.includes(nodeId);
      const next = exists ? currentList.filter(id => id !== nodeId) : [...currentList, nodeId];
      if (next.length === 0) {
        showToast('项目至少需要保留 1 个可用 Agent 节点', 'info');
        return currentList;
      }
      // If all nodes are selected again, store as [] (all published enabled)
      return next.length === nodes.length ? [] : next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onUpdateBoard({
        enabled_node_ids: enabledNodeIds,
        role_node_bindings: roleBindings,
      });
      showToast(`已保存项目「${board.title}」的 Agent 选用与角色分工配置`, 'success');
      onClose();
    } catch (e: any) {
      showToast(`保存失败: ${e?.message || e}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const goToGlobalFleetCenter = () => {
    onClose();
    window.location.hash = '#fleet';
  };

  const availableNodesForRole = (role: AgentRole) => {
    const pool = nodes.filter(n => isNodeEnabled(n.id));
    // Sort nodes that explicitly advertise this role to the top
    return [...pool].sort((a, b) => {
      const aHas = (a.roles || []).includes(role) ? 1 : 0;
      const bHas = (b.roles || []).includes(role) ? 1 : 0;
      return bHas - aHas;
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-indigo-50/70 via-white to-sky-50/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <span>项目 Agent 选用与角色分工配置</span>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                  项目：{board.title}
                </span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                从全局已发行的 Agent 算力池中勾选本项目使用的节点，并为前端、后端、联调测试、部署绑定默认执行节点
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goToGlobalFleetCenter}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white text-indigo-700 hover:bg-indigo-50 border border-indigo-200 shadow-2xs cursor-pointer transition-colors"
              title="前往顶部导航「Agent 发行中心」注册新机器或调整全局配额"
            >
              <span>全局 Agent 发行中心</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Section 1: Role -> Agent Binding Matrix */}
          <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                  1. 本项目角色分工默认绑定（拆卡与派发时按角色自动路由）
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  当卡片未单独指定节点时，将优先使用此处为该角色绑定的 Agent；若绑定节点今日额度耗尽，系统将在本项目已启用节点中自动故障转移。
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
              {PROJECT_ROLES.map(role => {
                const meta = ROLE_META[role];
                const candidates = availableNodesForRole(role);
                const currentVal = roleBindings[role] || 'auto';
                return (
                  <div key={role} className="bg-white border border-slate-200 rounded-xl p-3 space-y-1.5 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] px-2 py-0.5 rounded-md border font-semibold ${meta.color}`}>
                        {meta.label}
                      </span>
                      <span className="text-[10px] text-slate-400">{meta.desc}</span>
                    </div>
                    <select
                      value={currentVal}
                      onChange={e =>
                        setRoleBindings(prev => ({
                          ...prev,
                          [role]: e.target.value === 'auto' ? undefined : e.target.value,
                        }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 text-slate-800 font-medium outline-none focus:border-indigo-500 focus:bg-white"
                    >
                      <option value="auto">⚡ 按角色专长 + 剩余额度智能匹配</option>
                      {candidates.map(n => {
                        const remPct = Math.max(0, Math.round((1 - (n.quota_usage_ratio ?? 0)) * 100));
                        const matchTag = (n.roles || []).includes(role) ? '★推荐' : '通用';
                        return (
                          <option key={n.id} value={n.id}>
                            [{matchTag}] {n.name} ({n.transport.toUpperCase()} · 剩余额度 {remPct}%)
                          </option>
                        );
                      })}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Section 2: Select Published Agents Enabled for This Project */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-slate-800">
                  2. 勾选本项目启用的已发行 Agent 节点 ({nodes.filter(n => isNodeEnabled(n.id)).length}/{nodes.length})
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  以下列表来自全局「Agent 发行中心」。被勾选的 Agent 可参与本项目的任务拆分、派发与额度故障转移。
                </p>
              </div>
              {enabledNodeIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setEnabledNodeIds([])}
                  className="text-xs text-indigo-600 hover:text-indigo-800 font-medium cursor-pointer"
                >
                  恢复默认（启用全部已发行节点）
                </button>
              )}
            </div>

            {loading ? (
              <div className="text-center py-8 text-slate-400 text-xs">正在加载全局已发行 Agent...</div>
            ) : nodes.length === 0 ? (
              <div className="text-center py-10 bg-slate-50 rounded-xl border border-dashed border-slate-200 space-y-2">
                <div className="text-xs text-slate-500">全局发行中心暂无可用 Agent 节点</div>
                <button
                  type="button"
                  onClick={goToGlobalFleetCenter}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                >
                  <span>前往全局 Agent 发行中心注册</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {nodes.map(node => {
                  const enabled = isNodeEnabled(node.id);
                  const remPct = Math.max(0, Math.round((1 - (node.quota_usage_ratio ?? 0)) * 100));
                  const isOffline = node.status === 'offline';
                  const isQuotaLimited = !isOffline && (node.status === 'quota_exhausted' || node.quota_allowed === false);

                  return (
                    <div
                      key={node.id}
                      onClick={() => toggleNodeForProject(node.id)}
                      className={`rounded-xl border p-3.5 cursor-pointer transition-all flex items-start justify-between gap-3 ${
                        enabled
                          ? 'bg-indigo-50/30 border-indigo-300 ring-1 ring-indigo-500/20'
                          : 'bg-slate-50/60 border-slate-200 opacity-60 hover:opacity-90'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                          node.transport === 'ssh' ? 'bg-purple-100 text-purple-700' : 'bg-indigo-100 text-indigo-700'
                        }`}>
                          {node.transport === 'ssh' ? <Server className="w-4 h-4" /> : <Laptop className="w-4 h-4" />}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-xs text-slate-900 truncate">{node.name}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-100 text-slate-600">
                              {node.transport === 'ssh' ? `SSH ${node.host}` : `LOCAL (${node.executor})`}
                            </span>
                            {isOffline && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded bg-slate-200 text-slate-700">
                                ⚫ 离线
                              </span>
                            )}
                            {isQuotaLimited && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">
                                <ShieldAlert className="w-2.5 h-2.5" />今日限额已满
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {(node.roles || []).map(r => (
                              <span
                                key={r}
                                className={`text-[10px] px-1.5 py-0.2 rounded border ${ROLE_META[r]?.color || ''}`}
                              >
                                {ROLE_META[r]?.label || r}
                              </span>
                            ))}
                          </div>
                          <div className="text-[10px] text-slate-500 mt-1.5 font-mono">
                            今日已用 {node.used_runs_today}/{node.daily_max_runs || '∞'} 次 · 剩余额度 {remPct}% · 并发上限 {node.max_concurrency}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        <div className={`w-5 h-5 rounded-full flex items-center justify-center ${
                          enabled ? 'bg-indigo-600 text-white' : 'border border-slate-300 bg-white text-transparent'
                        }`}>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <span className="text-xs text-slate-500">
            提示：如需新增 SSH 远程机器、修改 Agent 命令行或调整每日额度上限，请前往顶栏「Agent 发行中心」。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-200 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="px-5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shadow-xs"
            >
              {saving ? '保存中...' : '保存本项目 Agent 配置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
