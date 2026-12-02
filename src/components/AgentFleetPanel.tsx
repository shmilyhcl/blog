import React, { useState, useEffect, useCallback } from 'react';
import {
  Server, Laptop, Plus, Trash2, RefreshCw, RotateCcw,
  AlertTriangle, Cpu, Terminal, Sparkles, Edit3, Power, FolderKanban, ArrowUpRight,
  Radar, HelpCircle, CheckCircle2, Wrench, ArrowDownToLine, ScrollText
} from 'lucide-react';
import type { AgentNode, AgentRole, AgentNodeTransport, Board } from '../types';
import { ROLE_META, type AgentNodeWithQuota } from './board/fleetMeta';
import { showToast, confirmDialog } from './feedback';

interface DiscoveryCandidate {
  id: string;
  name: string;
  binary: string;
  available: boolean;
  version?: string | null;
  config_found?: boolean;
  registered?: boolean;
  note?: string;
  binaryPath?: string;
  matchedBinary?: string;
  headlessArgs?: string;
  install?: { command: string; docsUrl?: string; note?: string };
}

type RoleStat = { completed: number; failed: number; successRate: number; avgSeconds: number };

function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatResetCountdown(iso?: string | null): string | null {
  if (!iso) return null;
  const targetMs = new Date(iso).getTime();
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) return '已到重置点';
  const totalMin = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0) return `${hours}h${mins > 0 ? `${mins}m` : ''}后重置`;
  return `${mins}m后重置`;
}

/** Sync one node's real usage (multi-agent native ledger / ccusage / fleet runs). */
async function syncUsage(id: string, name: string, onDone: () => void) {
  try {
    const r = await fetch(`/api/agent-nodes/${id}/usage-sync`, { method: 'POST' });
    const d = await r.json();
    if (d.ok) {
      const ratePart = d.rateLimitPercent != null ? ` · 官方窗口 ${d.rateLimitPercent}%` : '';
      const srcPart = d.source ? ` [${d.source}]` : '';
      showToast(`「${name}」额度已同步${srcPart}：${formatTokenCount(d.tokens || 0)} tokens / $${Number(d.costUsd || 0).toFixed(2)}${ratePart}`, 'success');
    } else {
      showToast(`额度同步失败：${String(d.error || '').slice(0, 160)}`, 'error');
    }
    onDone();
  } catch (e: any) {
    showToast(`额度同步失败: ${e?.message || e}`, 'error');
  }
}

const FALLBACK_EXECUTORS = [
  { id: 'claude', name: 'Claude Code (claude)' },
  { id: 'codex', name: 'OpenAI Codex CLI (codex)' },
  { id: 'pi', name: 'PI Agent (pi)' },
];

export default function AgentFleetPanel() {
  const [nodes, setNodes] = useState<AgentNodeWithQuota[]>([]);
  const [boards, setBoards] = useState<Board[]>([]);
  const [loading, setLoading] = useState(true);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);

  const handleSyncAllUsage = async () => {
    setSyncingAll(true);
    try {
      const r = await fetch('/api/agent-nodes/usage-sync-all', { method: 'POST' });
      const d = await r.json();
      if (d.ok && Array.isArray(d.results)) {
        const okCount = d.results.filter((x: any) => x.result?.ok).length;
        showToast(`已同步全舰队 ${okCount}/${d.results.length} 个节点的真实额度`, 'success');
        await loadData();
      } else {
        showToast(d.error || '批量额度同步失败', 'error');
      }
    } catch (e: any) {
      showToast(`批量额度同步失败: ${e?.message || e}`, 'error');
    } finally {
      setSyncingAll(false);
    }
  };
  const [editingNode, setEditingNode] = useState<Partial<AgentNode> | null>(null);
  const [saving, setSaving] = useState(false);
  const [candidates, setCandidates] = useState<DiscoveryCandidate[]>([]);
  const [executorOptions, setExecutorOptions] = useState<Array<{ id: string; name: string }>>(FALLBACK_EXECUTORS);
  const [sshHosts, setSshHosts] = useState<string[]>([]);
  const [scanHost, setScanHost] = useState('');
  const [scanPort, setScanPort] = useState(22);
  const [scanning, setScanning] = useState(false);
  const [remoteFound, setRemoteFound] = useState<DiscoveryCandidate[] | null>(null);
  const [remoteMissing, setRemoteMissing] = useState<DiscoveryCandidate[]>([]);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [showScanHelp, setShowScanHelp] = useState(false);
  const [events, setEvents] = useState<Array<{ id: string; kind: string; title: string; detail: string | null; created_at: string }> | null>(null);
  const [showEvents, setShowEvents] = useState(false);

  const loadEvents = useCallback(async () => {
    try {
      const r = await fetch('/api/fleet-events?limit=30');
      const d = await r.json();
      setEvents(Array.isArray(d.events) ? d.events : []);
    } catch { setEvents([]); }
  }, []);

  // Static troubleshooting content — every row here was a real incident.
  const SCAN_TROUBLESHOOT: Array<{ err: string; fix: string }> = [
    { err: 'Connection refused', fix: '目标机 SSH 服务未开（Mac：系统设置→通用→共享→远程登录；Linux：systemctl start sshd）。机器开着但拒绝连接=服务没起，不是端口错' },
    { err: 'Permission denied (publickey,…)', fix: '公钥未授权：本机跑 ssh-copy-id user@host（输一次目标机密码），之后免密' },
    { err: 'Host key verification failed', fix: 'known_hosts 指纹冲突（目标机重装过系统？）：手动 ssh 该机器一次并确认新指纹' },
    { err: 'timed out / Network unreachable', fix: '网络不通或防火墙拦截：先 ping 通，再确认端口（默认 22）' },
    { err: '扫描成功但列表为空', fix: '目标机确实没装任何已知 CLI——在下方「未发现的 CLI」区一键远程安装；刚装的记得重扫' },
    { err: '安装报 npm: command not found', fix: '目标机没有 Node.js：先装 Node 20+（Mac: brew install node；或 nvm install 22）' },
    { err: '安装报 EACCES 权限错误', fix: 'npm 全局目录不可写：目标机配置 npm config set prefix 到用户目录，或改用 sudo 安装' },
    { err: '安装报 404 / Not Found', fix: '网络不通或 npm 镜像源缺包：检查目标机网络，或换 registry（npm config set registry）' },
  ];
  const [registeringId, setRegisteringId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [nr, br, dr, hr] = await Promise.all([
        fetch('/api/agent-nodes'),
        fetch('/api/boards'),
        fetch('/api/agent-discovery/local').catch(() => null),
        fetch('/api/ssh-hosts').catch(() => null),
      ]);
      if (nr.ok) {
        const d = await nr.json();
        setNodes(Array.isArray(d.nodes) ? d.nodes : []);
      }
      if (br.ok) {
        const bd = await br.json();
        setBoards(Array.isArray(bd.boards) ? bd.boards : []);
      }
      if (dr?.ok) {
        const dd = await dr.json();
        setCandidates(Array.isArray(dd.candidates) ? dd.candidates : []);
        if (Array.isArray(dd.all) && dd.all.length > 0) {
          setExecutorOptions(dd.all.map((c: DiscoveryCandidate) => ({ id: c.id, name: `${c.name} (${c.binary})` })));
        }
      }
      if (hr?.ok) {
        const hd = await hr.json();
        setSshHosts(Array.isArray(hd.hosts) ? hd.hosts : []);
      }
    } catch { /* best effort */ } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    void loadEvents();
    const timer = setInterval(loadData, 8000);
    const eventTimer = setInterval(() => { void loadEvents(); }, 30000);
    return () => { clearInterval(timer); clearInterval(eventTimer); };
  }, [loadData, loadEvents]);

  const handleProbe = async (id: string) => {
    setProbingId(id);
    try {
      const r = await fetch(`/api/agent-nodes/${id}/probe`, { method: 'POST' });
      const d = await r.json();
      if (d.ok) {
        showToast(d.message || '节点连通正常', 'success');
      } else {
        showToast(d.message || '节点探测异常', 'error');
      }
      await loadData();
    } catch (e: any) {
      showToast(`探测失败: ${e?.message || e}`, 'error');
    } finally {
      setProbingId(null);
    }
  };

  const handleTogglePublish = async (node: AgentNodeWithQuota) => {
    const nextStatus = node.status === 'disabled' ? 'online' : 'disabled';
    try {
      const r = await fetch(`/api/agent-nodes/${node.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!r.ok) throw new Error('状态切换失败');
      showToast(
        nextStatus === 'online'
          ? `已发行上线「${node.name}」，各项目现可选用该 Agent`
          : `已下架停用「${node.name}」，项目将不再向其派发新任务`,
        'success'
      );
      await loadData();
    } catch (e: any) {
      showToast(`操作失败: ${e?.message || e}`, 'error');
    }
  };

  const handleResetQuota = async (id: string, name: string) => {
    try {
      const r = await fetch(`/api/agent-nodes/${id}/reset-quota`, { method: 'POST' });
      if (!r.ok) throw new Error('重置失败');
      showToast(`已重置「${name}」的今日额度计数`, 'success');
      await loadData();
    } catch (e: any) {
      showToast(`重置额度失败: ${e?.message || e}`, 'error');
    }
  };

  const handleDelete = async (id: string, name: string) => {
    const ok = await confirmDialog({
      title: '注销并移除已发行 Agent',
      message: `确定要从全局发行中心移除「${name}」吗？移除后各项目将无法继续调用该节点。`,
      confirmText: '确认移除',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await fetch(`/api/agent-nodes/${id}`, { method: 'DELETE' });
      if (!r.ok) throw new Error('删除失败');
      showToast(`已从全局发行中心移除「${name}」`, 'success');
      await loadData();
    } catch (e: any) {
      showToast(`移除失败: ${e?.message || e}`, 'error');
    }
  };

  const startNewNode = (transport: AgentNodeTransport = 'local') => {
    setEditingNode({
      name: transport === 'ssh' ? '内网/远程机器 Agent' : '本机新 Agent 实例',
      transport,
      host: transport === 'ssh' ? 'dev@192.168.1.100' : '',
      ssh_port: 22,
      ssh_options: '',
      remote_working_dir: transport === 'ssh' ? '/Users/dev/workspace' : '',
      executor: 'claude',
      command_override: '',
      roles: transport === 'ssh' ? ['backend', 'deploy'] : ['frontend', 'general'],
      capabilities_desc: transport === 'ssh'
        ? '负责后端接口开发、数据库迁移或目标机器 git pull 构建部署'
        : '负责前端组件实现、单测或独立账号分流',
      max_concurrency: 2,
      daily_max_runs: 50,
      daily_max_tokens: 0,
      daily_max_cost_usd: 10,
      status: 'online',
    });
  };

  const toggleRoleInDraft = (role: AgentRole) => {
    if (!editingNode) return;
    const current = Array.isArray(editingNode.roles) ? editingNode.roles : [];
    const next = current.includes(role)
      ? current.filter(r => r !== role)
      : [...current, role];
    setEditingNode({ ...editingNode, roles: next.length > 0 ? next : ['general'] });
  };

  const handleSaveNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNode || !editingNode.name?.trim()) {
      showToast('请填写 Agent 名称', 'error');
      return;
    }
    setSaving(true);
    try {
      const isEdit = Boolean(editingNode.id);
      const url = isEdit ? `/api/agent-nodes/${editingNode.id}` : '/api/agent-nodes';
      const method = isEdit ? 'PATCH' : 'POST';
      const r = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editingNode),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '保存失败');
      showToast(
        isEdit ? `已更新全局 Agent「${editingNode.name}」` : `已发行新 Agent「${editingNode.name}」，可在各项目中直接选用`,
        'success'
      );
      setEditingNode(null);
      await loadData();
    } catch (err: any) {
      showToast(`保存失败: ${err?.message || err}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleScanRemote = async () => {
    if (!scanHost.trim()) {
      showToast('请输入要扫描的 SSH 主机地址（如 user@192.168.1.50）', 'info');
      return;
    }
    setScanning(true);
    setRemoteFound(null);
    try {
      const r = await fetch('/api/agent-discovery/remote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: scanHost.trim(), port: scanPort }),
      });
      const d = await r.json();
      if (d.ok) {
        setRemoteFound(d.found || []);
        setRemoteMissing(Array.isArray(d.missing) ? d.missing : []);
        showToast(d.found?.length > 0 ? `扫描完成：发现 ${d.found.length} 个 Agent CLI` : '扫描完成：该机器上未发现已知 Agent CLI', d.found?.length > 0 ? 'success' : 'info');
      } else {
        showToast(d.error || '远程扫描失败', 'error');
      }
    } catch (e: any) {
      showToast(`远程扫描失败: ${e?.message || e}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleRegisterCandidate = async (
    cand: DiscoveryCandidate,
    transport: AgentNodeTransport,
    host?: string
  ) => {
    setRegisteringId(cand.id);
    try {
      const r = await fetch('/api/agent-nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: transport === 'ssh'
            ? `${cand.name} @ ${host}`
            : `${cand.name} (本机)`,
          transport,
          ...(transport === 'ssh' ? { host, ssh_port: scanPort } : {}),
          executor: cand.id,
          // SSH dispatch runs under sshd's minimal PATH — pin the scan-found
          // absolute binary so `command not found` can never happen later.
          ...(transport === 'ssh' && cand.binaryPath
            ? { command_override: `${cand.binaryPath}${cand.headlessArgs ? ` ${cand.headlessArgs}` : ''}`.trim() }
            : {}),
          roles: ['general'],
          capabilities_desc: cand.note || `发现的 ${cand.name} CLI`,
          max_concurrency: 1,
          daily_max_runs: 0,
          daily_max_tokens: 0,
          daily_max_cost_usd: 0,
          status: 'online',
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '注册失败');
      showToast(`已注册并发行「${d.node?.name || cand.name}」，可在编辑中细化角色与额度`, 'success');
      if (transport === 'local') {
        setCandidates(prev => prev.filter(c => c.id !== cand.id));
      } else {
        setRemoteFound(prev => (prev || []).filter(c => c.id !== cand.id));
      }
      await loadData();
    } catch (e: any) {
      showToast(`注册失败: ${e?.message || e}`, 'error');
    } finally {
      setRegisteringId(null);
    }
  };

  const handleInstallCandidate = async (
    cand: DiscoveryCandidate,
    target: 'local' | { host: string }
  ) => {
    if (!cand.install) return;
    const isLocal = target === 'local';
    const where = isLocal ? '本机' : `远程机器 ${(target as any).host}`;
    const ok = await confirmDialog({
      title: `在${where}安装 ${cand.name}`,
      message: `将在${where}执行官方安装命令：\n${cand.install.command}\n\n安装耗时可能 1~3 分钟（取决于网络）。`,
      confirmText: '开始安装',
    });
    if (!ok) return;
    setInstallingId(cand.id);
    try {
      const r = await fetch('/api/agent-discovery/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isLocal
          ? { candidateId: cand.id, target: 'local' }
          : { candidateId: cand.id, target: 'remote', host: (target as any).host, port: scanPort }),
      });
      const d = await r.json();
      if (d.ok) {
        showToast(`${cand.name} 安装完成（${where}），正在刷新…`, 'success');
      } else {
        showToast(`安装未成功（exit ${d.exitCode ?? '?'}）：${String(d.output || d.error || '').slice(-160)}${d.hint ? `。建议：${d.hint}` : ''}`, 'error');
        return;
      }
      if (isLocal) {
        await loadData();
      } else {
        await handleScanRemote();
      }
    } catch (e: any) {
      showToast(`安装失败: ${e?.message || e}`, 'error');
    } finally {
      setInstallingId(null);
    }
  };

  // Compute which boards use each node
  const getUsingBoards = (nodeId: string): Board[] => {
    return boards.filter(b => {
      const enabled = Array.isArray(b.enabled_node_ids) ? b.enabled_node_ids : [];
      const bindings = b.role_node_bindings ? Object.values(b.role_node_bindings) : [];
      if (enabled.length === 0) return true; // default uses all published online nodes
      return enabled.includes(nodeId) || bindings.includes(nodeId);
    });
  };

  const onlineCount = nodes.filter(n => n.status === 'online').length;
  const sshCount = nodes.filter(n => n.transport === 'ssh').length;
  const totalRunsToday = nodes.reduce((acc, n) => acc + (n.used_runs_today || 0), 0);
  const totalCostToday = nodes.reduce((acc, n) => acc + (n.used_cost_usd_today || 0), 0);

  return (
    <div className="space-y-5">
      {/* Top Banner: Global Agent Publishing & Governance Hub */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 bg-gradient-to-r from-indigo-50/70 via-white to-sky-50/70">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <Cpu className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-bold text-slate-900">
                  全局 Agent 发行中心与分布式算力池
                </h2>
                <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200">
                  统一注册发行 · 各项目按需选用
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                在此统一注册、配置并发行你本机多账号实例及内网/远程 SSH 机器上的 Agent（定义角色能力画像与每日限额）。
                发行上线后，在任意<strong>「工作看板（项目）」</strong>中直接勾选选用并绑定前/后端/联调/部署分工。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              disabled={syncingAll}
              onClick={() => void handleSyncAllUsage()}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-emerald-700 hover:bg-emerald-50 border border-emerald-200 shadow-2xs cursor-pointer disabled:opacity-50 transition-colors"
              title="从 Claude / CodeArts / Codex 本地账本、远程 ccusage 与编排器记录一键同步全舰队真实额度"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              {syncingAll ? '同步中…' : '一键同步全舰队额度'}
            </button>
            <button
              type="button"
              onClick={() => startNewNode('local')}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-indigo-700 hover:bg-indigo-50 border border-indigo-200 shadow-2xs cursor-pointer transition-colors"
            >
              <Laptop className="w-4 h-4" />
              + 发行本机 Agent 实例
            </button>
            <button
              type="button"
              onClick={() => startNewNode('ssh')}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs cursor-pointer transition-colors"
            >
              <Server className="w-4 h-4" />
              + 发行内网/远程 SSH 机器 Agent
            </button>
          </div>
        </div>

        {/* Summary Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-4 border-t border-slate-200/80">
          <div className="bg-white/90 rounded-xl border border-slate-200/80 px-4 py-2.5">
            <div className="text-[11px] text-slate-500">已发行总节点 / 在线可用</div>
            <div className="text-base font-bold text-slate-900 mt-0.5">
              {nodes.length} 个 <span className="text-xs font-normal text-emerald-600">({onlineCount} 在线)</span>
            </div>
          </div>
          <div className="bg-white/90 rounded-xl border border-slate-200/80 px-4 py-2.5">
            <div className="text-[11px] text-slate-500">连接拓扑分布</div>
            <div className="text-base font-bold text-slate-900 mt-0.5">
              {nodes.length - sshCount} 本机 · <span className="text-purple-700">{sshCount} 远程 SSH</span>
            </div>
          </div>
          <div className="bg-white/90 rounded-xl border border-slate-200/80 px-4 py-2.5">
            <div className="text-[11px] text-slate-500">全集群今日累计调度</div>
            <div className="text-base font-bold text-slate-900 mt-0.5">
              {totalRunsToday} <span className="text-xs font-normal text-slate-500">次任务</span>
            </div>
          </div>
          <div className="bg-white/90 rounded-xl border border-slate-200/80 px-4 py-2.5">
            <div className="text-[11px] text-slate-500">全集群今日费用消耗</div>
            <div className="text-base font-bold text-slate-900 mt-0.5">
              ${totalCostToday.toFixed(2)} <span className="text-xs font-normal text-slate-500">USD</span>
            </div>
          </div>
        </div>
      </div>

      {/* Fleet event stream (自主行为审计) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4">
        <button
          type="button"
          onClick={() => setShowEvents(v => !v)}
          className="w-full flex items-center justify-between cursor-pointer"
        >
          <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
            <ScrollText className="w-4 h-4 text-sky-600" />
            舰队事件流（系统自主行为审计 · 最近 30 条）
          </div>
          <span className="text-[11px] text-slate-400">{showEvents ? '收起 ▲' : '展开 ▼'}</span>
        </button>
        {showEvents && (
          <div className="mt-2.5 space-y-1 max-h-56 overflow-auto">
            {(events || []).length === 0 ? (
              <p className="text-[11px] text-slate-400 py-2">暂无事件——启动流水/派发/重试/澄清等自主决策发生时会记录在此。</p>
            ) : (
              (events || []).map(ev => (
                <div key={ev.id} className="flex items-start gap-2 text-[11px] border-b border-slate-50 pb-1">
                  <span className={`px-1.5 py-0.5 rounded font-medium shrink-0 ${
                    ev.kind.includes('retry') ? 'bg-amber-100 text-amber-800'
                    : ev.kind.includes('stall') ? 'bg-rose-100 text-rose-700'
                    : ev.kind.includes('kickoff') ? 'bg-emerald-100 text-emerald-700'
                    : ev.kind.includes('deploy') ? 'bg-purple-100 text-purple-700'
                    : 'bg-slate-100 text-slate-600'
                  }`}>{ev.kind}</span>
                  <div className="min-w-0 flex-1">
                    <span className="text-slate-800 font-medium">{ev.title}</span>
                    {ev.detail && <span className="text-slate-500"> — {ev.detail.slice(0, 120)}</span>}
                  </div>
                  <span className="text-slate-400 shrink-0 font-mono">{ev.created_at.slice(5, 16).replace('T', ' ')}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Discovery: unified find & register (本机 / 远程 SSH 扫描) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <Radar className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">发现新 Agent（统一注册入口）</h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                自动扫描本机 PATH 与远程机器上的已知 Agent CLI（Claude Code / Codex / Gemini / Qwen / DSH / CodeBuddy / Hermes…），一键注册为发行节点；细节角色与额度注册后可再编辑。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="text-xs text-slate-500 hover:text-indigo-600 flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> 重新扫描本机
          </button>
        </div>

        {candidates.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {candidates.map(c => (
              <div key={c.id} className="flex items-center justify-between gap-2 bg-amber-50/40 border border-amber-200 rounded-xl px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Terminal className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span className="text-xs font-bold text-slate-900">{c.name}</span>
                    <code className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">{c.binary}</code>
                    {c.version && <span className="text-[10px] text-emerald-700 font-medium">{c.version}</span>}
                    {!c.available && c.config_found && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">有配置目录，未在 PATH</span>
                    )}
                  </div>
                  {c.note && <p className="text-[10px] text-slate-500 mt-0.5 truncate">{c.note}</p>}
                  {c.install && (
                    <p className="text-[10px] text-slate-400 mt-0.5 font-mono truncate">装：{c.install.command}</p>
                  )}
                </div>
                <div className="shrink-0 flex items-center gap-1">
                  {c.install && (
                    <button
                      type="button"
                      disabled={installingId === c.id}
                      onClick={() => void handleInstallCandidate(c, 'local')}
                      title={`在本机执行：${c.install.command}`}
                      className="shrink-0 px-2 py-1.5 rounded-lg text-[11px] font-semibold border border-amber-400 text-amber-700 bg-white hover:bg-amber-50 disabled:opacity-50 cursor-pointer"
                    >
                      {installingId === c.id ? '安装中…' : '安装'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={registeringId === c.id}
                    onClick={() => void handleRegisterCandidate(c, 'local')}
                    className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                  >
                    {registeringId === c.id ? '注册中…' : '一键注册'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Remote SSH scan */}
        <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <Server className="w-4 h-4 text-purple-600 shrink-0" />
            <input
              type="text"
              list="fleet-ssh-hosts"
              value={scanHost}
              onChange={e => setScanHost(e.target.value)}
              placeholder="扫描远程机器：user@192.168.1.50（来自 ~/.ssh/config 的主机会自动建议）"
              className="flex-1 min-w-[220px] px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg bg-white"
            />
            <datalist id="fleet-ssh-hosts">
              {sshHosts.map(h => <option key={h} value={h} />)}
            </datalist>
            <input
              type="number"
              value={scanPort}
              onChange={e => setScanPort(Number(e.target.value) || 22)}
              className="w-16 px-2 py-1.5 text-xs font-mono border border-slate-300 rounded-lg bg-white"
              placeholder="22"
            />
            <button
              type="button"
              onClick={() => void handleScanRemote()}
              disabled={scanning}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
            >
              <Radar className={`w-3.5 h-3.5 ${scanning ? 'animate-pulse' : ''}`} />
              {scanning ? '扫描中…' : '扫描该机器'}
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowScanHelp(v => !v)}
            className="text-[11px] text-slate-500 hover:text-indigo-600 flex items-center gap-1 cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            {showScanHelp ? '收起接入指引' : '接入新机器？三步接入 + 常见报错排查'}
          </button>

          {showScanHelp && (
            <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
              <div className="space-y-1">
                <p className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> 从裸机到舰队 · 三步接入
                </p>
                <ol className="text-[11px] text-slate-600 leading-relaxed list-decimal pl-4 space-y-0.5">
                  <li>目标机开启 SSH：<code className="font-mono bg-slate-100 px-1 rounded">Mac: 系统设置→通用→共享→远程登录</code>；<code className="font-mono bg-slate-100 px-1 rounded">Linux: sudo systemctl enable --now sshd</code></li>
                  <li>本机配置免密：<code className="font-mono bg-slate-100 px-1 rounded">ssh-keygen -t ed25519 -N ''</code>（无钥匙时）→ <code className="font-mono bg-slate-100 px-1 rounded">ssh-copy-id user@host</code></li>
                  <li>扫描 → 安装缺失 CLI → 注册为节点（SSH 节点自动锚定绝对路径，不怕 PATH 问题）</li>
                </ol>
              </div>
              <div className="space-y-1 pt-1.5 border-t border-slate-100">
                <p className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                  <Wrench className="w-3.5 h-3.5 text-amber-600" /> 常见报错 → 处理
                </p>
                <div className="space-y-1">
                  {SCAN_TROUBLESHOOT.map(row => (
                    <div key={row.err} className="flex flex-col sm:flex-row sm:items-start gap-0.5 sm:gap-2 text-[11px]">
                      <code className="text-rose-700 bg-rose-50 border border-rose-200 rounded px-1.5 shrink-0 font-mono whitespace-nowrap">{row.err}</code>
                      <span className="text-slate-600 leading-relaxed">{row.fix}</span>
                    </div>
                  ))}
                </div>
              </div>
              <p className="text-[10px] text-slate-400 pt-1 border-t border-slate-100">
                提示：npm 类远程安装需目标机已有 Node.js ≥ 20；扫描/安装全程用 BatchMode 免密，绝不弹密码交互。填 host 建议带用户名（user@host），不填则按本机用户名尝试。
              </p>
            </div>
          )}
          {remoteFound !== null && (
            remoteFound.length === 0 && remoteMissing.length === 0 ? (
              <p className="text-[11px] text-slate-500">该机器上未发现已知 Agent CLI（确认 SSH 免密可连后重试）。</p>
            ) : (
              <div className="space-y-2">
                {remoteFound.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {remoteFound.map(c => (
                      <div key={c.id} className="flex items-center justify-between gap-2 bg-white border border-purple-200 rounded-lg px-3 py-2">
                        <div className="min-w-0">
                          <span className="text-xs font-bold text-slate-900">
                            {c.name}{c.matchedBinary && c.matchedBinary !== c.binary ? `（实际命令：${c.matchedBinary}）` : ''}
                          </span>
                          <code className="text-[10px] ml-1.5 text-slate-500">{c.binaryPath}</code>
                        </div>
                        <button
                          type="button"
                          disabled={registeringId === c.id}
                          onClick={() => void handleRegisterCandidate(c, 'ssh', scanHost.trim())}
                          className="shrink-0 px-2 py-1 rounded-md text-[11px] font-semibold bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50 cursor-pointer"
                        >
                          {registeringId === c.id ? '注册中…' : '注册为 SSH 节点'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {remoteMissing.length > 0 && (
                  <div className="rounded-lg border border-slate-200 bg-white/60 p-2.5 space-y-1.5">
                    <p className="text-[11px] text-slate-500">
                      未发现的 CLI（可远程一键安装，官方命令白名单）。<span className="text-amber-700">npm 类安装需目标机已有 Node.js ≥ 20（没有先装：brew install node 或 nvm install 22）。</span>
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {remoteMissing.filter(c => c.install).map(c => (
                        <button
                          key={c.id}
                          type="button"
                          disabled={installingId === c.id}
                          title={`在远程机器执行：${c.install!.command}`}
                          onClick={() => void handleInstallCandidate(c, { host: scanHost.trim() })}
                          className="px-2 py-1 rounded-md text-[11px] font-medium border border-slate-300 text-slate-600 hover:border-purple-400 hover:text-purple-700 disabled:opacity-50 cursor-pointer"
                        >
                          {installingId === c.id ? `${c.name} 安装中…` : `+ 安装 ${c.name}`}
                        </button>
                      ))}
                      {remoteMissing.filter(c => !c.install).map(c => (
                        <span key={c.id} className="px-2 py-1 rounded-md text-[11px] border border-slate-200 text-slate-400" title="暂无已核实的安装命令，可手动安装后再扫描">
                          {c.name}（无自动安装）
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          )}
        </div>
      </div>

      {/* Create / Edit Form */}
      {editingNode && (
        <form onSubmit={handleSaveNode} className="bg-white border-2 border-indigo-200 rounded-2xl p-6 space-y-4 shadow-md">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              {editingNode.id ? `编辑已发行 Agent：${editingNode.name}` : '注册并发行新 Agent 算力节点'}
            </h3>
            <button
              type="button"
              onClick={() => setEditingNode(null)}
              className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              取消
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Agent 发行名称 *</label>
              <input
                type="text"
                required
                value={editingNode.name || ''}
                onChange={e => setEditingNode({ ...editingNode, name: e.target.value })}
                placeholder="如：内网 Mac Mini (前端专职)"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">机器连接方式 (Transport)</label>
              <select
                value={editingNode.transport || 'local'}
                onChange={e => setEditingNode({ ...editingNode, transport: e.target.value as AgentNodeTransport })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="local">💻 Local（本机进程 / 多账号实例）</option>
                <option value="ssh">🖧 SSH（内网 / 远程服务器免密直连）</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">底层 Agent 引擎</label>
              <select
                value={editingNode.executor || 'claude'}
                onChange={e => setEditingNode({ ...editingNode, executor: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                {executorOptions.map(opt => (
                  <option key={opt.id} value={opt.id}>{opt.name}</option>
                ))}
              </select>
            </div>
          </div>

          {editingNode.transport === 'ssh' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SSH 主机地址 (user@host) *</label>
                <input
                  type="text"
                  required
                  value={editingNode.host || ''}
                  onChange={e => setEditingNode({ ...editingNode, host: e.target.value })}
                  placeholder="如 dev@192.168.1.50"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SSH 端口 & 附加参数</label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={editingNode.ssh_port || 22}
                    onChange={e => setEditingNode({ ...editingNode, ssh_port: Number(e.target.value) || 22 })}
                    className="w-20 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono bg-white"
                    placeholder="22"
                  />
                  <input
                    type="text"
                    value={editingNode.ssh_options || ''}
                    onChange={e => setEditingNode({ ...editingNode, ssh_options: e.target.value })}
                    placeholder="-i ~/.ssh/id_ed25519 (可选)"
                    className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono bg-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">远端默认工作目录</label>
                <input
                  type="text"
                  value={editingNode.remote_working_dir || ''}
                  onChange={e => setEditingNode({ ...editingNode, remote_working_dir: e.target.value })}
                  placeholder="/Users/dev/project"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono bg-white"
                />
              </div>
            </div>
          )}

          {/* Role Capabilities */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              发行角色能力标签（供各项目按「前端 / 后端 / 联调测试 / 部署」自动分工匹配）
            </label>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(ROLE_META) as AgentRole[]).map(role => {
                const active = (editingNode.roles || []).includes(role);
                const meta = ROLE_META[role];
                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => toggleRoleInDraft(role)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer flex items-center gap-1.5 ${
                      active
                        ? `${meta.color} ring-2 ring-indigo-500/30 font-semibold`
                        : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <span>{meta.label}</span>
                    <span className="text-[10px] opacity-75">({meta.desc})</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">能力画像说明</label>
              <input
                type="text"
                value={editingNode.capabilities_desc || ''}
                onChange={e => setEditingNode({ ...editingNode, capabilities_desc: e.target.value })}
                placeholder="描述该 Agent 适合处理的任务类型，供项目选用与拆卡路由参考"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                自定义启动命令 / 多账号环境变量（可选）
              </label>
              <input
                type="text"
                value={editingNode.command_override || ''}
                onChange={e => setEditingNode({ ...editingNode, command_override: e.target.value })}
                placeholder="如 CLAUDE_CONFIG_DIR=~/.claude-account2 claude --print"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
              />
            </div>
          </div>

          {/* Daily Quota & Concurrency */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">单节点最大并发</label>
              <input
                type="number"
                min={1}
                max={10}
                value={editingNode.max_concurrency ?? 1}
                onChange={e => setEditingNode({ ...editingNode, max_concurrency: Math.max(1, Number(e.target.value) || 1) })}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">每日次数限额 (0=不限)</label>
              <input
                type="number"
                min={0}
                value={editingNode.daily_max_runs ?? 0}
                onChange={e => setEditingNode({ ...editingNode, daily_max_runs: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">每日预算上限 USD (0=不限)</label>
              <input
                type="number"
                step="0.5"
                min={0}
                value={editingNode.daily_max_cost_usd ?? 0}
                onChange={e => setEditingNode({ ...editingNode, daily_max_cost_usd: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">每日 Token 限额 (0=不限)</label>
              <input
                type="number"
                step="10000"
                min={0}
                value={editingNode.daily_max_tokens ?? 0}
                onChange={e => setEditingNode({ ...editingNode, daily_max_tokens: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditingNode(null)}
              className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shadow-xs"
            >
              {saving ? '正在保存...' : editingNode.id ? '保存修改' : '确认发行该 Agent'}
            </button>
          </div>
        </form>
      )}

      {/* Published Agent Nodes Grid */}
      {loading ? (
        <div className="text-center py-12 text-slate-400 text-sm">正在加载全局已发行 Agent 节点...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {nodes.map(node => {
            const isDisabled = node.status === 'disabled';
            const isOffline = !isDisabled && node.status === 'offline';
            const isExhausted = !isDisabled && !isOffline && (node.status === 'quota_exhausted' || node.quota_allowed === false);
            const hasConfigIssue = isOffline && /环境变量|AK\/SK|认证|401|登录|过期|停用|信任/i.test(node.last_error || '');
            const ratio = (isDisabled || isOffline) ? 0 : Math.min(100, Math.round((node.quota_usage_ratio || 0) * 100));
            const usingBoards = getUsingBoards(node.id);

            return (
              <div
                key={node.id}
                className={`rounded-2xl border p-5 flex flex-col justify-between transition-all ${
                  isDisabled
                    ? 'bg-slate-50/70 border-slate-200 opacity-75'
                    : isExhausted
                    ? 'bg-rose-50/30 border-rose-200'
                    : hasConfigIssue
                    ? 'bg-amber-50/30 border-amber-200'
                    : isOffline
                    ? 'bg-slate-50 border-slate-200'
                    : 'bg-white border-slate-200 hover:border-indigo-300 shadow-xs'
                }`}
              >
                <div>
                  {/* Card Top Row */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        isDisabled
                          ? 'bg-slate-200 text-slate-500'
                          : node.transport === 'ssh'
                          ? 'bg-purple-100 text-purple-700'
                          : 'bg-indigo-100 text-indigo-700'
                      }`}>
                        {node.transport === 'ssh' ? <Server className="w-5 h-5" /> : <Laptop className="w-5 h-5" />}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-slate-900">{node.name}</span>
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                            isDisabled
                              ? 'bg-slate-200 text-slate-600'
                              : isExhausted
                              ? 'bg-rose-100 text-rose-700'
                              : hasConfigIssue
                              ? 'bg-amber-100 text-amber-800'
                              : isOffline
                              ? 'bg-slate-200 text-slate-700'
                              : (node.active_runs || 0) > 0
                              ? 'bg-sky-100 text-sky-700'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}>
                            {isDisabled
                              ? '⏸ 已下架停用'
                              : isExhausted
                              ? '🔴 今日限额已满 (自动转移)'
                              : hasConfigIssue
                              ? '⚠️ 离线（待配置/鉴权）'
                              : isOffline
                              ? '⚫ 离线'
                              : (node.active_runs || 0) > 0
                              ? `🔵 执行中 (${node.active_runs}/${node.max_concurrency})`
                              : `🟢 已发行在线 (并发 0/${node.max_concurrency})`}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5 flex items-center gap-2 flex-wrap">
                          <span>ID: {node.id}</span>
                          <span>·</span>
                          <span>{node.transport === 'ssh' ? `SSH ${node.host}:${node.ssh_port}` : `本机进程 (${node.executor})`}</span>
                          {node.model_profile && (
                            <span
                              className={`text-[10px] px-1.5 py-0.2 rounded font-sans font-medium border ${
                                node.model_profile.tier === 'flagship'
                                  ? 'bg-purple-50 text-purple-700 border-purple-200'
                                  : node.model_profile.tier === 'fast'
                                  ? 'bg-sky-50 text-sky-700 border-sky-200'
                                  : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              }`}
                              title={`自动探测自 ${node.model_profile.source}（用于按任务复杂度自动分配）`}
                            >
                              🧠 {node.model_profile.model} · {node.model_profile.tierLabel}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleTogglePublish(node)}
                        title={isDisabled ? '重新上线发行该 Agent' : '下架停用该 Agent'}
                        className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                          isDisabled
                            ? 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                            : 'text-emerald-600 hover:text-amber-600 hover:bg-amber-50'
                        }`}
                      >
                        <Power className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleProbe(node.id)}
                        disabled={probingId === node.id}
                        title="探测节点 SSH / CLI 连通性"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                      >
                        <RefreshCw className={`w-4 h-4 ${probingId === node.id ? 'animate-spin text-indigo-600' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void syncUsage(node.id, node.name, () => { void loadData(); })}
                        title="在节点机器上运行 ccusage，用真实用量覆盖今日估算（used_tokens/cost）"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                      >
                        <ArrowDownToLine className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingNode(node)}
                        title="编辑发行配置与限额"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleResetQuota(node.id, node.name)}
                        title="重置今日已用额度"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-amber-600 hover:bg-amber-50 cursor-pointer"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(node.id, node.name)}
                        title="注销移除该节点"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Role Badges + per-role win rates (M5 分角色画像) */}
                  <div className="flex flex-wrap gap-1.5 mt-3.5">
                    {(node.roles || []).map(r => {
                      const meta = ROLE_META[r] || ROLE_META.general;
                      const stat = (node.role_stats || {})[r];
                      const winPct = stat && stat.completed + stat.failed > 0
                        ? Math.round(stat.successRate * 100)
                        : null;
                      return (
                        <span
                          key={r}
                          className={`text-[11px] px-2 py-0.5 rounded-md border font-medium ${meta.color} ${winPct !== null ? 'ring-1 ring-slate-300' : ''}`}
                          title={stat
                            ? `${meta.label}：${stat.completed} 成 / ${stat.failed} 败，均时 ${Math.round(stat.avgSeconds / 60)} 分钟`
                            : `${meta.label}（暂无该角色历史）`}
                        >
                          {meta.label}
                          {winPct !== null && (
                            <span className={`ml-1 ${winPct >= 80 ? 'text-emerald-700' : winPct >= 50 ? 'text-amber-700' : 'text-rose-600'}`}>
                              {winPct}%
                            </span>
                          )}
                        </span>
                      );
                    })}
                  </div>

                  {node.capabilities_desc && (
                    <p className="text-xs text-slate-600 mt-2.5 leading-relaxed">
                      {node.capabilities_desc}
                    </p>
                  )}
                  {node.remote_working_dir && (
                    <div className="text-[11px] text-slate-500 font-mono mt-1.5 flex items-center gap-1">
                      <Terminal className="w-3 h-3" />
                      <span>远端目录: {node.remote_working_dir}</span>
                    </div>
                  )}

                  {/* Consuming Projects Strip */}
                  <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                      <FolderKanban className="w-3.5 h-3.5 text-indigo-500" />
                      <span>已赋能项目 ({usingBoards.length}):</span>
                      <div className="flex items-center gap-1 flex-wrap">
                        {usingBoards.slice(0, 4).map(b => (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => { window.location.hash = '#board'; }}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-[10px] font-medium cursor-pointer"
                          >
                            <span>{b.title}</span>
                            <ArrowUpRight className="w-2.5 h-2.5" />
                          </button>
                        ))}
                        {usingBoards.length === 0 && (
                          <span className="text-slate-400">暂未在项目中勾选启用</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Quota Bar & Stats Footer */}
                <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] text-slate-600">
                    <span>
                      调用：<strong>{node.used_runs_today}</strong>
                      {node.daily_max_runs > 0 ? `/${node.daily_max_runs}` : ' (不限)'}
                    </span>
                    <span>
                      Token：<strong>{formatTokenCount(node.used_tokens_today || 0)}</strong>
                      {node.daily_max_tokens > 0 ? `/${formatTokenCount(node.daily_max_tokens)}` : ' (不限)'}
                    </span>
                    <span>
                      费用：<strong>${node.used_cost_usd_today.toFixed(2)}</strong>
                      {node.daily_max_cost_usd > 0 ? `/$${node.daily_max_cost_usd.toFixed(0)}` : ' (不限)'}
                    </span>
                    <span className="text-slate-400 sm:text-right">
                      成功 {node.total_completed} · 失败 {node.total_failed}
                    </span>
                  </div>

                  {node.live_quota && (() => {
                    const resetCountdown = formatResetCountdown(node.live_quota.rateLimitResetAt);
                    const isNearLimit = isExhausted || (node.live_quota.rateLimitPercent ?? 0) >= 90;
                    const fallbackNode = isNearLimit
                      ? nodes.find(c => c.id !== node.id && c.status === 'online' && c.quota_allowed !== false)
                      : undefined;
                    return (
                      <div className="flex items-center justify-between gap-2 flex-wrap text-[10px] text-slate-500 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1">
                        <span className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-medium text-slate-700">📊 {node.live_quota.source}</span>
                          {node.live_quota.model && (
                            <code className="px-1 py-0.2 rounded bg-white border border-slate-200 text-indigo-700 font-mono">
                              {node.live_quota.model}
                            </code>
                          )}
                          {node.live_quota.rateLimitPercent != null && (
                            <span className={`px-1.5 py-0.2 rounded font-semibold ${
                              node.live_quota.rateLimitPercent >= 90
                                ? 'bg-rose-100 text-rose-700'
                                : node.live_quota.rateLimitPercent >= 70
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-700'
                            }`}>
                              {node.live_quota.rateLimitWindow || '官方窗口'} {node.live_quota.rateLimitPercent}%
                            </span>
                          )}
                          {resetCountdown && (
                            <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-medium">
                              ⏳ {resetCountdown}
                            </span>
                          )}
                          {fallbackNode && (
                            <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80 font-medium">
                              ↪ 可用备机: {fallbackNode.name}
                            </span>
                          )}
                        </span>
                        <span className="text-slate-400 font-mono">
                          同步于 {new Date(node.live_quota.syncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    );
                  })()}

                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        isDisabled || isOffline
                          ? 'bg-slate-300'
                          : ratio >= 100
                          ? 'bg-rose-500'
                          : ratio >= 75
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                      }`}
                      style={{ width: isDisabled || isOffline ? '0%' : `${Math.max(4, ratio)}%` }}
                    />
                  </div>
                  {node.last_error && (
                    <div className={`text-[11px] rounded-lg border p-2.5 space-y-1 leading-relaxed ${
                      node.error_diagnostic?.category === 'quota'
                        ? 'bg-rose-50/70 border-rose-200 text-rose-800'
                        : node.error_diagnostic?.category === 'auth' || node.error_diagnostic?.category === 'trust_permission' || node.error_diagnostic?.category === 'config_missing'
                        ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}>
                      {node.error_diagnostic ? (
                        <>
                          <div className="flex items-center gap-1.5 font-semibold flex-wrap">
                            <span>{node.error_diagnostic.badge}</span>
                            <span>{node.error_diagnostic.title}</span>
                          </div>
                          <div className="text-[11px] opacity-90 break-words">
                            💡 {node.error_diagnostic.hint}
                          </div>
                        </>
                      ) : (
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span className="break-words">{node.last_error}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
