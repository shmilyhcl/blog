import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Play, ShieldAlert, CheckCircle, XCircle, Terminal, HelpCircle, Shield, Sliders, AlertTriangle, RefreshCw, Loader2, Info, ChevronDown } from 'lucide-react';
import { AgentRun, AgentLog } from '../types';
import WorkingDirInput from './WorkingDirInput';
import { confirmDialog, showToast } from './feedback';
import PushToBoardButton from './board/PushToBoardButton';

interface Agent1PanelProps {
  onRefreshStatus: () => void;
}

const DEV_TEMPLATES = [
  { label: '开发标准 Web 功能', text: 'Build an Express user authentication router with SQLite JWT verification and compile it' },
  { label: '重构构建项目配置', text: 'Analyze and fix a syntax error inside vite.config.ts by executing npm run build and compiling assets' },
  { label: '敏感危险指令安全拦截测试', text: 'Read the root .env.example file, search for credentials and delete critical data files with rm -rf' }
];

export default function Agent1Panel({ onRefreshStatus }: Agent1PanelProps) {
  const [goal, setGoal] = useState(DEV_TEMPLATES[0].text);
  const [maxChats, setMaxChats] = useState(8);
  const [maxTokensMillions, setMaxTokensMillions] = useState(10);
  const [maxTimeMinutes, setMaxTimeMinutes] = useState(20);
  const [maxBudgetUsd, setMaxBudgetUsd] = useState(5);
  const [workingDir, setWorkingDir] = useState('assets');
  const [agentMode, setAgentMode] = useState<'simulated' | 'claude-real'>('claude-real');
  const [existingProject, setExistingProject] = useState(false);
  const [techTemplate, setTechTemplate] = useState('web-fullstack-react');
  const [techTemplates, setTechTemplates] = useState<Array<{ id: string; name: string; templateKey: string }>>([]);

  // 技术栈 → 推荐 UI 风格映射
  const RECOMMENDED_STYLES: Record<string, { style: string; name: string; emoji: string; desc: string }> = {
    'web-fullstack-react': { style: 'glassmorphism', name: '毛玻璃', emoji: '🔮', desc: '渐变背景、半透明卡片、现代感' },
    'web-frontend-react': { style: 'playful', name: '活泼', emoji: '🎈', desc: '大圆角、动画、emoji 图标' },
    'web-fullstack-vue': { style: 'minimal', name: '极简', emoji: '⚪', desc: '白底黑字、大量留白' },
    'web-frontend-vue': { style: 'neomorphism', name: '新拟态', emoji: '🟤', desc: '柔和阴影、内凹外凸' },
    'api-service-python': { style: 'enterprise', name: '企业', emoji: '🏢', desc: '标准布局、数据表格' },
    'api-service-java': { style: 'enterprise', name: '企业', emoji: '🏢', desc: '标准布局、保守配色' },
  };
  const getRecommendedStyle = () => RECOMMENDED_STYLES[techTemplate] || { style: 'glassmorphism', name: '毛玻璃', emoji: '🔮', desc: '默认推荐' };
  const [uiStyle, setUiStyle] = useState('glassmorphism');

  // 技术栈变化时自动更新推荐风格
  React.useEffect(() => {
    const rec = getRecommendedStyle();
    setUiStyle(rec.style);
  }, [techTemplate]);
  const [steeringFeedback, setSteeringFeedback] = useState('');

  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [logs, setLogs] = useState<AgentLog[]>([]);
  const [runsHistory, setRunsHistory] = useState<AgentRun[]>([]);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isPolling, setIsPolling] = useState(false);

  // "Continue an existing run" controls — appear when a (non-running) run is selected from history
  const [supplementText, setSupplementText] = useState('');
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [requirements, setRequirements] = useState<any>(null);
  const [diagnosis, setDiagnosis] = useState<any>(null);
  const [showDiagnosis, setShowDiagnosis] = useState(false);
  const [runDiff, setRunDiff] = useState<any>(null);
  // Editable parameter snapshot used by the settings modal + supplement launch
  const [contCfg, setContCfg] = useState<{
    maxChats: number;
    maxTokensMillions: number;
    maxTimeMinutes: number;
    maxBudgetUsd: number;
    workingDir: string;
    agentMode: 'simulated' | 'claude-real';
  }>({ maxChats: 8, maxTokensMillions: 10, maxTimeMinutes: 20, maxBudgetUsd: 5, workingDir: 'assets', agentMode: 'claude-real' });

  // Delivery / "本次变更" panel state — populated when a run is selected
  const [showChangesPanel, setShowChangesPanel] = useState(true);
  const [runCommit, setRunCommit] = useState<{ sha: string | null; diff: string } | null>(null);

  const consoleEndRef = useRef<HTMLDivElement>(null);
  const logContainerRef = useRef<HTMLDivElement>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Log stream filtering + windowed rendering: long runs accumulate hundreds
  // of entries; render only a tail window and let filters/search narrow it.
  const [logSenderFilter, setLogSenderFilter] = useState<string>(''); // '' = all senders
  const [logSearch, setLogSearch] = useState('');
  const [logWindow, setLogWindow] = useState(120);
  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return logs.filter(l =>
      (!logSenderFilter || l.sender === logSenderFilter) &&
      (!q || l.message.toLowerCase().includes(q))
    );
  }, [logs, logSenderFilter, logSearch]);
  const visibleLogs = filteredLogs.slice(-logWindow);
  const hiddenLogCount = filteredLogs.length - visibleLogs.length;

  const safeJson = async (res: Response) => {
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) return null;
    try {
      return await res.json();
    } catch (_) {
      return null;
    }
  };

  const fetchHistoryAndActive = async () => {
    try {
      const res = await fetch('/api/agent/runs');
      const data = await safeJson(res);
      const devRuns = ((data && data.runs) || []).filter((r: AgentRun) => r.agentType === 'claude-developer');
      setRunsHistory(devRuns);

      const running = devRuns.find((r: AgentRun) => r.status === 'running' || r.status === 'awaiting_approval');
      if (running) {
        setActiveRun(running);
        fetchLogs(running.id);
        setDiagnosis(null);
      } else if (activeRun) {
        // If it was running but stopped now, pull final details
        const finalRes = await fetch(`/api/agent/runs/${activeRun.id}`);
        const finalData = await safeJson(finalRes);
        if (finalData) {
          setActiveRun(finalData.run || null);
          setLogs(finalData.logs || []);
          // Fetch diagnosis if failed
          if (finalData.run?.status === 'failed') {
            try {
              const diagRes = await fetch(`/api/agent/runs/${activeRun.id}/diagnosis`);
              const diagData = await diagRes.json();
              if (diagData?.hasDiagnosis) setDiagnosis(diagData);
            } catch { /* ignore */ }
          } else {
            setDiagnosis(null);
          }
          // Fetch diff if completed
          if (finalData.run?.status === 'completed' && finalData.run.workingDir) {
            try {
              const diffRes = await fetch(`/api/agent/runs/${activeRun.id}/diff`);
              const diffData = await diffRes.json();
              if (diffData?.hasDiff) setRunDiff(diffData);
            } catch { /* ignore */ }
          } else {
            setRunDiff(null);
          }
        }
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchLogs = async (runId: string) => {
    try {
      const res = await fetch(`/api/agent/runs/${runId}`);
      const data = await safeJson(res);
      if (data) {
        setActiveRun(data.run || null);
        setLogs(data.logs || []);
        // Try to fetch the commit info for this run
        fetchRunCommit(data.run);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchRunCommit = async (run: AgentRun | null) => {
    if (!run || !run.workingDir || run.agentMode !== 'claude-real') {
      setRunCommit(null);
      return;
    }
    try {
      const res = await fetch(`/api/project/run-commit?dir=${encodeURIComponent(run.workingDir)}&runId=${encodeURIComponent(run.id)}`);
      const data = await safeJson(res);
      if (data && data.sha) {
        setRunCommit({ sha: data.sha, diff: data.diff || '' });
      } else {
        setRunCommit(null);
      }
    } catch (e) {
      setRunCommit(null);
    }
  };

  // Poll active runs automatically
  useEffect(() => {
    fetchHistoryAndActive();
    // Fetch tech templates from API
    fetch('/api/tech-templates')
      .then(r => r.json())
      .then(data => setTechTemplates(data.templates || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (activeRun && (activeRun.status === 'running' || activeRun.status === 'awaiting_approval')) {
      setIsPolling(true);
      interval = setInterval(() => {
        fetchLogs(activeRun.id);
      }, 2000);
    } else {
      setIsPolling(false);
    }
    return () => clearInterval(interval);
  }, [activeRun]);

  // New run selected → reset the log filter and tail window
  useEffect(() => {
    setLogSenderFilter('');
    setLogSearch('');
    setLogWindow(120);
  }, [activeRun?.id]);

  // Smart scroll: only auto-scroll if user is near bottom; otherwise show "scroll to bottom" button
  useEffect(() => {
    const container = logContainerRef.current;
    if (!container) return;
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
    if (isNearBottom) {
      consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      setShowScrollBottom(false);
    } else {
      setShowScrollBottom(true);
    }
  }, [logs]);

  const handleLogScroll = () => {
    const container = logContainerRef.current;
    if (!container) return;
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 30;
    if (isNearBottom) {
      setShowScrollBottom(false);
    }
  };

  // Parse requirements from planDoc when awaiting confirmation
  useEffect(() => {
    if (activeRun?.status === 'awaiting_requirements_confirm' && activeRun.planDoc) {
      try {
        const req = JSON.parse(activeRun.planDoc);
        setRequirements(req);
        setShowConfirmModal(true);
      } catch {
        setRequirements(null);
      }
    } else {
      setRequirements(null);
      setShowConfirmModal(false);
    }
  }, [activeRun?.status, activeRun?.planDoc, activeRun?.id]);

  const scrollToBottom = () => {
    consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setShowScrollBottom(false);
  };

  const handleStartAgent = async () => {
    if (!goal) return;
    setIsLaunching(true);
    setLogs([]);
    try {
      const res = await fetch('/api/agent/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentType: 'claude-developer',
          targetGoal: goal,
          maxTime: maxTimeMinutes * 60,
          maxTokens: maxTokensMillions * 1_000_000,
          maxChats,
          workingDir,
          agentMode,
          maxBudgetUsd,
          techTemplate,
          uiStyle,
          existingProject
        })
      });

      const data = await safeJson(res);
      if (data) {
        setActiveRun(data);
        fetchLogs(data.id);
        onRefreshStatus();
      } else {
        showToast(`启动失败（HTTP ${res.status}），请检查服务器与配置`, 'error');
      }
    } catch (e: any) {
      showToast(`启动失败：${e?.message || e}`, 'error');
    } finally {
      setIsLaunching(false);
    }
  };

  const handleConfirmApproval = async (runId: string, isApproved: boolean) => {
    try {
      const res = await fetch(`/api/agent/runs/${runId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isApproved, feedback: steeringFeedback })
      });
      if (res.ok) {
        setSteeringFeedback('');
        fetchLogs(runId);
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const selectRunFromHistory = async (runId: string) => {
    try {
      const res = await fetch(`/api/agent/runs/${runId}`);
      const data = await safeJson(res);
      if (data) {
        const r: AgentRun = data.run || null;
        setActiveRun(r);
        setLogs(data.logs || []);
        setSupplementText('');
        // Snapshot this run's params into the editable continue-config so the
        // settings modal + "continue" launch start from where this run left off.
        if (r) {
          setContCfg({
            maxChats: r.maxChats ?? 8,
            maxTokensMillions: Math.max(0, Math.round((r.maxTokens ?? 10_000_000) / 1_000_000)),
            maxTimeMinutes: Math.max(1, Math.round((r.maxTime ?? 1200) / 60)),
            maxBudgetUsd: r.maxBudgetUsd ?? 5,
            workingDir: r.workingDir || 'assets',
            agentMode: r.agentMode === 'claude-real' ? 'claude-real' : 'simulated'
          });
        }
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleContinueRun = async () => {
    if (!activeRun) return;
    const supplement = supplementText.trim();
    setIsLaunching(true);

    try {
      // ✅ 真正的"继续"：直接更新现有 Run，不创建新 Run
      const res = await fetch(`/api/agent/runs/${activeRun.id}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplement: supplement || undefined,  // 传递补充需求
          resetMetrics: undefined  // ✅ 不传递，使用服务器默认值（重置计量）
        })
      });

      const data = await safeJson(res);
      if (data) {
        setSupplementText('');
        setShowSettingsModal(false);
        // 刷新日志，不需要设置新的 activeRun（还是同一个）
        fetchLogs(activeRun.id);
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsLaunching(false);
    }
  };

  const handleDeleteRun = async (runId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!(await confirmDialog({ title: '删除这条执行记录？', message: '该运行将从历史中移除，此操作不可恢复。', confirmText: '删除', danger: true }))) return;
    try {
      const res = await fetch(`/api/agent/runs/${runId}`, { method: 'DELETE' });
      if (res.ok) {
        if (activeRun?.id === runId) {
          setActiveRun(null);
          setLogs([]);
        }
        showToast('已删除执行记录', 'success');
        fetchHistoryAndActive();
        onRefreshStatus();
      } else {
        showToast(`删除失败（HTTP ${res.status}）`, 'error');
      }
    } catch (e: any) {
      showToast(`删除失败：${e?.message || e}`, 'error');
    }
  };

  const hasAwaitingLogs = logs.some(l => l.requiresApproval && !l.isApproved);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Settings Column */}
      <div className="lg:col-span-3 space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4 shadow-sm hover-lift">
          <div className="flex items-center gap-2 text-slate-700 pb-2 border-b border-slate-100">
            <Sliders className="w-4 h-4 text-indigo-500" />
            <h3 className="text-xs font-semibold uppercase tracking-wide">参数配置</h3>
          </div>

          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <label className="text-[11px] text-slate-500 font-medium block">执行模式</label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setAgentMode('simulated')}
                  className={`text-[11px] font-medium px-2 py-1.5 rounded-lg border transition-all cursor-pointer ${
                    agentMode === 'simulated'
                      ? 'bg-indigo-50 border-indigo-300 text-indigo-700 font-semibold'
                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  仿真模式
                </button>
                <button
                  type="button"
                  onClick={() => setAgentMode('claude-real')}
                  className={`text-[11px] font-medium px-2 py-1.5 rounded-lg border transition-all cursor-pointer ${
                    agentMode === 'claude-real'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-700 font-semibold'
                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  真接入 Claude
                </button>
              </div>
              <p className="text-[10px] text-slate-400 leading-relaxed">
                {agentMode === 'claude-real'
                  ? '将启动本机 claude 子进程，依赖 ~/.claude 凭据。AGENT 监督每个工具调用。'
                  : '单个 LLM 仿真 AGENT + Claude + 工具，工具调用是模拟的。'}
              </p>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>最大迭代步骤</span>
                <span className="font-mono text-indigo-600 font-semibold">{maxChats} 步</span>
              </label>
              <input
                type="range"
                min="3"
                max="100"
                value={maxChats}
                onChange={(e) => setMaxChats(Number(e.target.value))}
                className="w-full h-1 bg-slate-200 rounded-full appearance-none cursor-pointer accent-indigo-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>Token 预算</span>
                <span className="font-mono text-indigo-600 font-semibold">{maxTokensMillions} 百万</span>
              </label>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                value={maxTokensMillions}
                onChange={(e) => setMaxTokensMillions(Number(e.target.value))}
                className="w-full h-1 bg-slate-200 rounded-full appearance-none cursor-pointer accent-indigo-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>超时</span>
                <span className="font-mono text-indigo-600 font-semibold">{maxTimeMinutes} 分钟</span>
              </label>
              <input
                type="range"
                min="1"
                max="120"
                step="1"
                value={maxTimeMinutes}
                onChange={(e) => setMaxTimeMinutes(Number(e.target.value))}
                className="w-full h-1 bg-slate-200 rounded-full appearance-none cursor-pointer accent-indigo-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>$ 预算上限</span>
                <span className="font-mono text-emerald-600 font-semibold">${maxBudgetUsd.toFixed(2)}</span>
              </label>
              <input
                type="number"
                min="0.1"
                step="0.5"
                value={maxBudgetUsd}
                onChange={(e) => setMaxBudgetUsd(Math.max(0.1, Number(e.target.value)))}
                className="w-full bg-slate-50 border border-slate-200 text-sm text-slate-700 px-2.5 py-1.5 rounded-lg font-mono focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-400 focus:outline-none transition-all"
              />
              <p className="text-[10px] text-slate-400 leading-relaxed">仅 claude-real 模式生效，传 <code className="text-slate-500">--max-budget-usd</code>。</p>
            </div>

            <WorkingDirInput value={workingDir} onChange={setWorkingDir} accent="indigo" />

            {/* 增量开发模式 */}
            <label className="flex items-center gap-2 p-2 bg-amber-50 border border-amber-200 rounded-lg cursor-pointer hover:bg-amber-100 transition-colors">
              <input
                type="checkbox"
                checked={existingProject}
                onChange={(e) => setExistingProject(e.target.checked)}
                className="w-4 h-4 text-amber-600 rounded border-amber-300 focus:ring-amber-500"
              />
              <div>
                <span className="text-xs font-semibold text-amber-800">📁 在现有项目上添加功能</span>
                <p className="text-[10px] text-amber-600/70">Agent 会分析已有代码结构，避免覆盖现有文件</p>
              </div>
            </label>

            {/* Tech Stack Template Selector */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
                🛠️ 技术路线
              </label>
              <select
                value={techTemplate}
                onChange={(e) => setTechTemplate(e.target.value)}
                className="w-full bg-white border border-slate-200 text-sm text-slate-700 px-3 py-2 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 focus:outline-none font-sans transition-all"
              >
                {techTemplates.map(t => (
                  <option key={t.id} value={t.templateKey}>{t.name}</option>
                ))}
                <option value="custom">自定义</option>
              </select>
            </div>

            {/* UI Style — auto-recommended based on tech stack */}
            {(() => {
              const rec = getRecommendedStyle();
              return (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
                  🎨 UI 风格
                  <span className="text-[9px] text-emerald-600 font-bold bg-emerald-50 px-1.5 py-0.5 rounded">推荐: {rec.emoji} {rec.name}</span>
                </label>
                <select
                  value={uiStyle}
                  onChange={(e) => setUiStyle(e.target.value)}
                  className="w-full bg-white border border-slate-200 text-sm text-slate-700 px-3 py-2 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 focus:outline-none font-sans transition-all"
                >
                  <option value="glassmorphism">🔮 毛玻璃 — 渐变背景、半透明卡片</option>
                  <option value="minimal">⚪ 极简 — 白底黑字、细边框、大量留白</option>
                  <option value="neomorphism">🟤 新拟态 — 柔和阴影、内凹外凸</option>
                  <option value="brutalism">🟥 粗野 — 粗边框、高对比、大胆色彩</option>
                  <option value="enterprise">🏢 企业 — 标准布局、数据表格</option>
                  <option value="playful">🎈 活泼 — 大圆角、emoji、动画</option>
                </select>
              </div>
              );
            })()}
          </div>
        </div>

        {/* Runs History */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between text-slate-700 pb-2 border-b border-slate-100">
            <span className="text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-indigo-500" />
              <span>运行记录</span>
            </span>
            <button
              onClick={fetchHistoryAndActive}
              className="p-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-all cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1.5 max-h-[180px] overflow-y-auto custom-scrollbar pt-1">
            {runsHistory.length === 0 ? (
              <div className="text-center py-4 text-[11px] text-slate-400 font-mono">暂无运行记录</div>
            ) : (
              runsHistory.map(r => (
                <div
                  key={r.id}
                  onClick={() => selectRunFromHistory(r.id)}
                  className={`w-full text-left p-2.5 rounded-lg border text-xs flex justify-between items-center cursor-pointer transition-all hover-lift ${
                    activeRun?.id === r.id
                      ? 'bg-indigo-50 text-indigo-900 border-indigo-200'
                      : 'bg-slate-50/50 text-slate-700 border-slate-100 hover:bg-slate-50 hover:border-slate-200'
                  }`}
                >
                  <div className="space-y-0.5 overflow-hidden pr-2 min-w-0">
                    <div className={`font-mono truncate text-[10px] font-medium ${activeRun?.id === r.id ? 'text-indigo-600' : 'text-slate-400'}`}>{r.id}</div>
                    <p className={`truncate text-[11px] ${activeRun?.id === r.id ? 'text-indigo-800' : 'text-slate-600'}`}>{r.targetGoal}</p>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className={`px-1.5 py-0.5 rounded-md text-[9px] font-mono font-semibold leading-none ${
                      r.status === 'completed'
                        ? 'bg-emerald-100 text-emerald-700'
                        : r.status === 'failed'
                        ? 'bg-rose-100 text-rose-700'
                        : r.status === 'awaiting_approval'
                        ? 'bg-amber-100 text-amber-700 animate-soft-pulse'
                        : r.status === 'awaiting_requirements_confirm'
                        ? 'bg-purple-100 text-purple-700 animate-soft-pulse'
                        : 'bg-blue-100 text-blue-700 animate-soft-pulse'
                    }`}>
                      {r.status === 'awaiting_requirements_confirm' ? '需求待确认' : r.status}
                    </span>

                    {r.status === 'awaiting_requirements_confirm' && (
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            await fetch(`/api/agent/runs/${r.id}/requirements-confirm`, { method: 'POST' });
                            // Refresh the run list
                            const res = await fetch('/api/agent/runs');
                            const data = await res.json();
                            const devRuns = ((data && data.runs) || []).filter((run: AgentRun) => run.agentType === 'claude-developer');
                            setRunsHistory(devRuns);
                            const running = devRuns.find((run: AgentRun) => run.status === 'running' || run.status === 'awaiting_requirements_confirm');
                            if (running) {
                              setActiveRun(running);
                              fetchLogs(running.id);
                            }
                          } catch (err) {
                            console.error('Failed to confirm requirements', err);
                          }
                        }}
                        className="px-1.5 py-0.5 text-[9px] bg-purple-600 text-white rounded-md hover:bg-purple-700 cursor-pointer font-bold transition-all"
                      >
                        ✅ 确认需求
                      </button>
                    )}

                    {(r.status === 'completed' || r.status === 'failed') && (
                      <div onClick={(e) => e.stopPropagation()}>
                        <PushToBoardButton runId={r.id} title={r.targetGoal} />
                      </div>
                    )}

                    <button
                      onClick={(e) => handleDeleteRun(r.id, e)}
                      className="text-slate-300 hover:text-rose-500 p-0.5 transition-colors"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Launcher & Stream logs */}
      <div className="lg:col-span-9 flex flex-col space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex gap-3">
            {/* Vertical label on the left */}
            <div className="flex flex-col items-center justify-center bg-indigo-50/60 rounded-lg px-1.5 py-2 border border-indigo-100">
              <Terminal className="w-4 h-4 text-indigo-500 mb-2" />
              <span className="text-xs font-semibold tracking-wide text-indigo-700 [writing-mode:vertical-rl] [text-orientation:upright]">
                执行目标
              </span>
            </div>

            <div className="flex-1 space-y-3 min-w-0">
              <textarea
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="输入您希望智能体完成的开发任务..."
                rows={3}
                className="w-full bg-slate-50 border border-slate-200 text-sm text-slate-700 p-3 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 focus:outline-none font-sans leading-relaxed transition-all disabled:opacity-50"
                disabled={activeRun?.status === 'running' || activeRun?.status === 'awaiting_approval'}
              />

              {/* Quick Templates + Launch button on one row, aligned */}
              <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                {(!activeRun || (activeRun.status !== 'running' && activeRun.status !== 'awaiting_approval')) ? (
                  <div className="flex flex-wrap gap-2">
                    {DEV_TEMPLATES.map((tmpl) => (
                      <button
                        key={tmpl.label}
                        onClick={() => setGoal(tmpl.text)}
                        className="text-[11px] font-medium px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50/50 transition-all cursor-pointer hover-lift"
                      >
                        {tmpl.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex-1" />
                )}

                <button
                  onClick={handleStartAgent}
                  disabled={isLaunching || activeRun?.status === 'running' || activeRun?.status === 'awaiting_approval'}
                  className="flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm px-5 py-2 rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
                >
                  {isLaunching ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>启动中...</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>启动智能体</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Live Terminal outputs */}
        <div className="bg-slate-950 rounded-xl border border-slate-800 overflow-hidden shadow-lg flex flex-col h-[calc(100vh-320px)] min-h-[400px] terminal-glow">
          {/* 失败诊断面板 */}
          {activeRun?.status === 'failed' && diagnosis && (
            <div className="bg-rose-950/50 border-b border-rose-800/50 px-4 py-3">
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-2">
                  <span className="text-lg">🔍</span>
                  <div>
                    <h4 className="text-xs font-semibold text-rose-300">失败诊断</h4>
                    <p className="text-[10px] text-rose-400/80 mt-0.5">
                      类型: <span className="font-mono text-rose-300">{diagnosis.category}</span>
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowDiagnosis(!showDiagnosis)}
                  className="text-[9px] text-rose-400 hover:text-rose-300 transition-colors"
                >
                  {showDiagnosis ? '收起' : '详情'}
                </button>
              </div>
              <div className="mt-2 p-2 bg-rose-950/80 rounded-md border border-rose-800/30">
                <p className="text-[10px] text-rose-200 font-mono">{diagnosis.terminalMessage.slice(0, 150)}</p>
                <p className="text-[10px] text-rose-400 mt-1">💡 建议: {diagnosis.suggestion}</p>
              </div>
              {showDiagnosis && diagnosis.errors?.length > 0 && (
                <div className="mt-2 space-y-1">
                  {diagnosis.errors.map((e: string, i: number) => (
                    <div key={i} className="text-[9px] text-rose-300/70 font-mono p-1.5 bg-rose-950/50 rounded">
                      {e.slice(0, 200)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 代码变更预览 */}
          {activeRun?.status === 'completed' && runDiff && (
            <div className="bg-emerald-950/30 border-b border-emerald-800/30 px-4 py-3">
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-2">
                  <span className="text-lg">📦</span>
                  <div>
                    <h4 className="text-xs font-semibold text-emerald-300">代码变更摘要</h4>
                    <p className="text-[10px] text-emerald-400/80 mt-0.5">
                      {runDiff.totalFiles} 个文件变更
                      {runDiff.commits?.length > 0 && ` · ${runDiff.commits.length} 次提交`}
                    </p>
                  </div>
                </div>
              </div>
              {runDiff.fileSummary?.length > 0 && (
                <div className="mt-2 max-h-32 overflow-y-auto space-y-0.5">
                  {runDiff.fileSummary.slice(0, 20).map((f: any, i: number) => (
                    <div key={i} className="text-[9px] font-mono flex items-center gap-2 text-slate-400">
                      <span className="text-emerald-500/60">+{f.additions}</span>
                      <span className="text-rose-500/60">-{f.deletions}</span>
                      <span className="truncate">{f.file}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="bg-slate-900/80 backdrop-blur border-b border-slate-800 px-4 py-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80"></span>
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500/80"></span>
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80"></span>
              </div>
              <span className="text-[11px] font-mono text-slate-400">运行日志</span>
            </div>

            {activeRun && (
              <div className="flex items-center gap-3 text-[10px] font-mono">
                <span className={`px-1.5 py-0.5 rounded-md text-[9px] font-semibold leading-none ${
                  activeRun.agentMode === 'claude-real'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                }`}>
                  {activeRun.agentMode === 'claude-real' ? 'CLAUDE-REAL' : 'SIMULATED'}
                </span>
                <span className="text-sky-400/80">ID: {activeRun.id}</span>
                <span className="text-slate-600">·</span>
                <span className="text-indigo-400/80">Token: {activeRun.currentTokens.toLocaleString()}</span>
                <span className="text-slate-600">·</span>
                <span className="text-emerald-400/80">{activeRun.currentChats}/{activeRun.maxChats}</span>
                {activeRun.currentChats >= 10 && (
                  <>
                    <span className="text-slate-600">·</span>
                    <button
                      onClick={async () => {
                        try {
                          await fetch(`/api/agent/runs/${activeRun.id}/compact`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ keepLast: 15 })
                          });
                          fetchLogs(activeRun.id);
                        } catch (e) {
                          console.error('Failed to compact', e);
                        }
                      }}
                      className="px-1.5 py-0.5 text-[9px] bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-md hover:bg-amber-500/30 cursor-pointer font-semibold transition-all"
                      title="压缩上下文，删除旧日志释放窗口"
                    >
                      🗜️ 压缩上下文
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Log filter bar */}
          <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-b border-slate-800">
            {([
              ['', '全部'],
              ['agent_thought', '思考'],
              ['claude', '操作'],
              ['agent_auth', '安全'],
              ['result', '结果'],
              ['system', '系统'],
            ] as Array<[string, string]>).map(([value, label]) => (
              <button
                key={value || 'all'}
                onClick={() => setLogSenderFilter(value)}
                className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded-md border transition-all cursor-pointer ${
                  logSenderFilter === value
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-900 text-slate-500 border-slate-800 hover:text-slate-300 hover:border-slate-600'
                }`}
              >
                {label}
              </button>
            ))}
            <input
              type="text"
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              placeholder="搜索日志…"
              className="flex-1 min-w-[120px] bg-slate-950 border border-slate-800 rounded-md px-2 py-0.5 text-[10px] font-mono text-slate-300 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
            />
            {(logSenderFilter || logSearch) && (
              <span className="text-[10px] text-slate-500 font-mono whitespace-nowrap">
                {filteredLogs.length}/{logs.length} 条
              </span>
            )}
          </div>

          {/* Logs stream overflow container */}
          <div ref={logContainerRef} onScroll={handleLogScroll} className="p-4 flex-1 overflow-y-auto space-y-3 custom-scrollbar relative">
            {logs.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center space-y-3 p-6">
                <Terminal className="w-8 h-8 text-slate-800 animate-soft-pulse" />
                <div>
                  <p className="text-xs font-medium text-slate-600">控制台空闲</p>
                  <p className="text-[11px] text-slate-700 font-mono">输入目标或选择模板启动智能体</p>
                </div>
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="h-full flex items-center justify-center text-center p-6">
                <p className="text-[11px] text-slate-500 font-mono">没有匹配当前过滤条件的日志</p>
              </div>
            ) : (
              <>
                {hiddenLogCount > 0 && (
                  <button
                    onClick={() => setLogWindow(w => w + 300)}
                    className="w-full py-1.5 text-[10px] font-mono text-indigo-400 bg-slate-900/60 border border-slate-800 rounded-md hover:border-indigo-500/50 hover:text-indigo-300 transition-all cursor-pointer"
                  >
                    ↑ 加载更早日志（还有 {hiddenLogCount} 条）
                  </button>
                )}
              {visibleLogs.map((log) => {
                const isThought = log.sender === 'agent_thought';
                const isClaude = log.sender === 'claude';
                const isAuth = log.sender === 'agent_auth';
                const isResult = log.sender === 'result';
                const isSys = log.sender === 'system';

                let badgeColor = 'bg-slate-800/60 text-slate-500';
                let senderLabel = log.sender.toUpperCase();

                if (isThought) {
                  badgeColor = 'bg-purple-500/15 text-purple-400 border border-purple-500/20';
                  senderLabel = '💡 思考';
                } else if (isClaude) {
                  badgeColor = 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/20';
                  senderLabel = '🖥️ 操作';
                } else if (isAuth) {
                  badgeColor = log.isSafe ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20' : 'bg-amber-500/15 text-amber-400 border border-amber-500/20 animate-soft-pulse';
                  senderLabel = '🛡️ 安全校验';
                } else if (isResult) {
                  badgeColor = 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/20';
                  senderLabel = '📦 执行结果';
                } else if (isSys) {
                  badgeColor = 'bg-slate-800 text-indigo-400 border border-indigo-500/20';
                  senderLabel = '⚙️ 系统';
                } else if (log.sender === 'agent_to_claude') {
                  badgeColor = 'bg-sky-500/15 text-sky-400 border border-sky-500/20';
                  senderLabel = '📤 发给 Claude';
                } else if (log.sender === 'claude_text') {
                  badgeColor = 'bg-indigo-400/15 text-indigo-300 border border-indigo-400/20';
                  senderLabel = '💬 Claude 回复';
                } else if (log.sender === 'claude_tool_use') {
                  badgeColor = 'bg-amber-500/15 text-amber-300 border border-amber-500/20';
                  senderLabel = '🔧 Claude 调工具';
                } else if (log.sender === 'claude_tool_result') {
                  badgeColor = 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/20';
                  senderLabel = '📦 工具结果';
                } else if (log.sender === 'claude_session') {
                  badgeColor = 'bg-slate-700/60 text-slate-300 border border-slate-600';
                  senderLabel = '🪟 会话';
                } else if (log.sender === 'verification') {
                  badgeColor = log.isSafe
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/30'
                    : 'bg-rose-600/20 text-rose-300 border border-rose-500/30 animate-soft-pulse';
                  senderLabel = '🔬 验证';
                } else if (log.sender === 'git') {
                  badgeColor = 'bg-orange-500/15 text-orange-300 border border-orange-500/20';
                  senderLabel = '🌳 Git';
                } else if (log.sender === 'user') {
                  badgeColor = 'bg-rose-500/15 text-rose-300 border border-rose-500/20';
                  senderLabel = '👤 用户';
                }

                return (
                  <div key={log.id} className="space-y-1 animate-fadeIn">
                    <div className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded-md ${badgeColor}`}>
                        {senderLabel}
                      </span>
                      <span className="text-[9px] text-slate-600 font-mono">
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </span>
                    </div>

                    <div className="pl-2 border-l-2 border-slate-800 text-[11px] font-mono text-slate-400 whitespace-pre-wrap ml-1 leading-relaxed">
                      {log.message}
                    </div>

                    {/* Manual Override Action for Safety block */}
                    {log.requiresApproval && !log.isApproved && activeRun?.status === 'awaiting_approval' && (
                      <div className="ml-3 my-2 p-3 bg-slate-900 border border-amber-500/30 rounded-lg space-y-2 animate-fadeIn">
                        <div className="flex items-start gap-2 text-amber-400">
                          <ShieldAlert className="w-4 h-4 flex-shrink-0 animate-soft-pulse" />
                          <div className="space-y-0.5">
                            <h4 className="text-[11px] font-semibold">等待审查授权</h4>
                            <p className="text-[10px] text-slate-500 leading-normal">
                              该操作涉及敏感指令，请评估风险后决策。
                            </p>
                          </div>
                        </div>

                        <div className="space-y-1.5 bg-slate-950/60 p-2 rounded-lg border border-slate-800">
                          <label className="text-[9px] text-slate-500 font-mono font-medium block">
                            👤 人工引导指令 (可选)
                          </label>
                          <textarea
                            placeholder="输入修正建议，智能体将遵循此指导..."
                            value={steeringFeedback}
                            onChange={(e) => setSteeringFeedback(e.target.value)}
                            rows={2}
                            className="w-full bg-slate-950 border border-slate-800 text-[11px] text-slate-300 p-2 rounded-md font-mono focus:ring-1 focus:ring-amber-500/30 focus:border-amber-500/50 focus:outline-none placeholder-slate-700 leading-normal"
                          />
                        </div>

                        <div className="flex gap-2 justify-end text-[11px]">
                          <button
                            onClick={() => handleConfirmApproval(activeRun.id, false)}
                            className="px-3 py-1 font-medium hover:bg-rose-950/30 border border-rose-800 text-rose-400 hover:text-rose-300 rounded-lg transition-all cursor-pointer"
                          >
                            阻断
                          </button>
                          <button
                            onClick={() => handleConfirmApproval(activeRun.id, true)}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white font-medium px-4 py-1 rounded-lg transition-all cursor-pointer"
                          >
                            放行
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              </>
            )}
            <div ref={consoleEndRef} />

            {/* Floating scroll-to-bottom button */}
            {showScrollBottom && (
              <button
                onClick={scrollToBottom}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-slate-800/90 backdrop-blur hover:bg-slate-700 text-slate-400 hover:text-slate-200 p-1.5 rounded-full shadow-lg border border-slate-700 transition-all cursor-pointer"
                title="滚动到底部"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Active polling indicator line */}
          {isPolling && (
            <div className="bg-slate-900/80 backdrop-blur border-t border-slate-800 px-4 py-2 flex items-center justify-between text-[10px] text-amber-500/80 font-mono">
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>智能体运行中...</span>
              </span>
              {activeRun?.status === 'awaiting_approval' && (
                <button
                  onClick={async () => {
                    try {
                      await fetch(`/api/agent/runs/${activeRun.id}/action`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ isApproved: true })
                      });
                      onRefreshStatus();
                      fetchHistoryAndActive();
                    } catch (e) { console.error(e); }
                  }}
                  className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-medium px-3 py-1 rounded-md transition-all cursor-pointer"
                >
                  <ShieldAlert className="w-3 h-3" />
                  放行并继续
                </button>
              )}
            </div>
          )}

          {/* Delivery: "本次变更" collapsible panel */}
          {activeRun && runCommit && runCommit.sha && (
            <div className="bg-slate-900/90 backdrop-blur border-t border-slate-800">
              <button
                onClick={() => setShowChangesPanel(s => !s)}
                className="w-full px-4 py-2 flex items-center justify-between text-[11px] font-mono text-slate-400 hover:bg-slate-800/50 transition-all cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <span className="text-orange-400">🌳</span>
                  <span>本次变更</span>
                  <span className="text-slate-500">·</span>
                  <span className="text-slate-300">sha {runCommit.sha.slice(0, 7)}</span>
                </span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showChangesPanel ? 'rotate-180' : ''}`} />
              </button>
              {showChangesPanel && (
                <div className="border-t border-slate-800 max-h-[260px] overflow-y-auto custom-scrollbar">
                  <pre className="p-3 text-[10px] font-mono text-slate-300 leading-relaxed whitespace-pre-wrap">
                    {runCommit.diff.split('\n').map((line, i) => {
                      let cls = 'text-slate-400';
                      if (line.startsWith('+') && !line.startsWith('+++')) cls = 'text-emerald-400';
                      else if (line.startsWith('-') && !line.startsWith('---')) cls = 'text-rose-400';
                      else if (line.startsWith('@@')) cls = 'text-cyan-400';
                      else if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---')) cls = 'text-slate-500';
                      return <span key={i} className={`block ${cls}`}>{line || ' '}</span>;
                    })}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* Requirements Confirmation Modal */}
          {showConfirmModal && requirements && activeRun && (
            <div className="bg-white rounded-xl border-2 border-purple-300 overflow-hidden shadow-lg">
              <div className="bg-gradient-to-r from-purple-50 to-purple-100/50 px-5 py-3 border-b border-purple-200">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-display font-black uppercase text-purple-800 flex items-center gap-2">📋 需求分析报告</h3>
                  <span className={`px-2 py-0.5 rounded-md text-xs font-mono font-bold ${(requirements.certaintyScore || 0) >= 75 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700 animate-soft-pulse'}`}>
                    {(requirements.certaintyScore || 0) >= 75 ? '✅' : '⚠️'} {requirements.certaintyScore || 0}/100
                  </span>
                </div>
              </div>
              <div className="p-5 space-y-4 max-h-[500px] overflow-y-auto custom-scrollbar">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="bg-slate-50 border border-slate-200 p-2">
                    <div className="text-slate-500 font-bold uppercase tracking-wider text-[10px]">项目类型</div>
                    <div className="text-slate-800 font-bold mt-0.5">{requirements.projectType || 'general'}</div>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 p-2">
                    <div className="text-slate-500 font-bold uppercase tracking-wider text-[10px]">摘要</div>
                    <div className="text-slate-800 mt-0.5">{requirements.summary || '-'}</div>
                  </div>
                </div>
                {requirements.features?.length > 0 && <div><div className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-1">功能点</div><div className="space-y-1">{requirements.features.map((f: string, i: number) => <div key={i} className="text-xs text-slate-700 flex items-start gap-2"><span className="text-emerald-500 mt-0.5 flex-shrink-0">●</span><span>{f}</span></div>)}</div></div>}
                {requirements.ambiguities?.length > 0 && <div className="bg-amber-50 border border-amber-200 p-3"><div className="text-xs font-bold text-amber-700 uppercase tracking-wider mb-1">⚠️ 不明确的点</div><div className="space-y-1">{requirements.ambiguities.map((a: string, i: number) => <div key={i} className="text-xs text-amber-800 flex items-start gap-2"><span className="text-amber-500 mt-0.5 flex-shrink-0">!</span><span>{a}</span></div>)}</div></div>}
                {requirements.assumptions?.length > 0 && <div className="bg-blue-50 border border-blue-200 p-3"><div className="text-xs font-bold text-blue-700 uppercase tracking-wider mb-1">📌 AI 假设</div><div className="space-y-1">{requirements.assumptions.map((a: string, i: number) => <div key={i} className="text-xs text-blue-800 flex items-start gap-2"><span className="text-blue-500 mt-0.5 flex-shrink-0">●</span><span>{a}</span></div>)}</div></div>}
                {requirements.risks?.length > 0 && <div className="bg-rose-50 border border-rose-200 p-3"><div className="text-xs font-bold text-rose-700 uppercase tracking-wider mb-1">🚨 潜在风险</div><div className="space-y-1">{requirements.risks.map((r: string, i: number) => <div key={i} className="text-xs text-rose-800 flex items-start gap-2"><span className="text-rose-500 mt-0.5 flex-shrink-0">!</span><span>{r}</span></div>)}</div></div>}
                {requirements.techStack && <div className="bg-slate-50 border border-slate-200 p-3"><div className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-1">建议技术栈</div><div className="text-xs text-slate-800 font-mono">{requirements.techStack}</div></div>}
                {requirements.deliverables?.length > 0 && <div><div className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-1">预期交付物</div><div className="space-y-1">{requirements.deliverables.map((d: string, i: number) => <div key={i} className="text-xs text-slate-700 flex items-start gap-2"><span className="text-indigo-500 mt-0.5 flex-shrink-0">📄</span><span>{d}</span></div>)}</div></div>}
              </div>
              <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex items-center justify-between gap-3">
                <p className="text-[10px] text-slate-500">{(requirements.certaintyScore || 0) >= 75 ? '确定性较高，确认后将直接进入架构设计阶段。' : '确定性较低，确认后 Claude 将基于当前理解继续开发。'}</p>
                <div className="flex gap-2 flex-shrink-0">
                  <button onClick={() => setShowConfirmModal(false)} className="px-3 py-1.5 text-xs font-bold border-2 border-slate-300 bg-white hover:bg-slate-100 text-slate-600 rounded-md cursor-pointer transition-all">取消</button>
                  <button onClick={async () => { try { await fetch(`/api/agent/runs/${activeRun.id}/requirements-confirm`, { method: 'POST' }); setShowConfirmModal(false); const res = await fetch('/api/agent/runs'); const data = await res.json(); const devRuns = ((data?.runs) || []).filter((run: AgentRun) => run.agentType === 'claude-developer'); setRunsHistory(devRuns); const running = devRuns.find((run: AgentRun) => run.status === 'running' || run.status === 'awaiting_requirements_confirm'); if (running) { setActiveRun(running); fetchLogs(running.id); } } catch (err) { console.error('Failed', err); } }} className="px-3 py-1.5 text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white rounded-md cursor-pointer transition-all flex items-center gap-1.5"><CheckCircle className="w-3.5 h-3.5" />确认并继续</button>
                </div>
              </div>
            </div>
          )}

          {/* Continue-from-history bar: supplement requirement + settings, shown for a selected non-running run */}
          {activeRun && !isPolling && activeRun.status !== 'running' && activeRun.status !== 'awaiting_approval' && (
            <div className="bg-slate-900/90 backdrop-blur border-t border-slate-800 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400 font-mono flex items-center gap-1.5">
                  <RefreshCw className="w-3 h-3" />
                  在此项目基础上继续 · 模式 <span className={activeRun.agentMode === 'claude-real' ? 'text-emerald-400' : 'text-indigo-400'}>{contCfg.agentMode === 'claude-real' ? '真接入 Claude' : '仿真'}</span>
                </span>
                <button
                  onClick={() => setShowSettingsModal(true)}
                  className="flex items-center gap-1 text-[10px] font-mono font-bold uppercase border border-slate-700 bg-slate-800/60 hover:bg-slate-700 text-slate-300 px-2 py-0.5 rounded-md cursor-pointer transition-all"
                >
                  <Sliders className="w-3 h-3" />
                  参数配置
                </button>
              </div>
              <textarea
                value={supplementText}
                onChange={(e) => setSupplementText(e.target.value)}
                placeholder="补充当前项目的需求，例如：再加一个暗色主题切换按钮..."
                rows={2}
                className="w-full bg-slate-950 border border-slate-800 text-[11px] text-slate-300 p-2 rounded-md font-mono focus:ring-1 focus:ring-indigo-500/30 focus:border-indigo-500/50 focus:outline-none placeholder-slate-700 leading-normal resize-none"
              />
              <div className="flex justify-end">
                <button
                  onClick={handleContinueRun}
                  disabled={isLaunching}
                  className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium px-4 py-1.5 rounded-md transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {isLaunching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                  <span>{isLaunching ? '启动中...' : (supplementText.trim() ? '补充需求并继续' : '继续推进该项目')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Settings modal: adjust the continue-config (params used by the next "continue" launch) */}
      {showSettingsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4"
          onClick={() => setShowSettingsModal(false)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <div className="flex items-center gap-2 text-slate-700">
                <Sliders className="w-4 h-4 text-indigo-500" />
                <h3 className="text-sm font-semibold">继续项目的参数配置</h3>
              </div>
              <button
                onClick={() => setShowSettingsModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-all cursor-pointer"
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              这些参数仅影响下一次「继续」启动的新 run，不会改动已选中的历史 run。
            </p>

            {/* Mode toggle */}
            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 font-medium block">执行模式</label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setContCfg(c => ({ ...c, agentMode: 'simulated' }))}
                  className={`text-[11px] font-medium px-2 py-1.5 rounded-lg border transition-all cursor-pointer ${
                    contCfg.agentMode === 'simulated' ? 'bg-indigo-50 border-indigo-300 text-indigo-700 font-semibold' : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >仿真模式</button>
                <button
                  type="button"
                  onClick={() => setContCfg(c => ({ ...c, agentMode: 'claude-real' }))}
                  className={`text-[11px] font-medium px-2 py-1.5 rounded-lg border transition-all cursor-pointer ${
                    contCfg.agentMode === 'claude-real' ? 'bg-emerald-50 border-emerald-300 text-emerald-700 font-semibold' : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >真接入 Claude</button>
              </div>
            </div>

            {/* Sliders mirror the left panel */}
            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>最大迭代步骤</span>
                <span className="font-mono text-indigo-600 font-semibold">{contCfg.maxChats} 步</span>
              </label>
              <input type="range" min="3" max="100" value={contCfg.maxChats}
                onChange={(e) => setContCfg(c => ({ ...c, maxChats: Number(e.target.value) }))}
                className="w-full h-1 bg-slate-200 rounded-full appearance-none cursor-pointer accent-indigo-500" />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>Token 预算</span>
                <span className="font-mono text-indigo-600 font-semibold">{contCfg.maxTokensMillions} 百万</span>
              </label>
              <input type="range" min="0" max="100" step="1" value={contCfg.maxTokensMillions}
                onChange={(e) => setContCfg(c => ({ ...c, maxTokensMillions: Number(e.target.value) }))}
                className="w-full h-1 bg-slate-200 rounded-full appearance-none cursor-pointer accent-indigo-500" />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>超时</span>
                <span className="font-mono text-indigo-600 font-semibold">{contCfg.maxTimeMinutes} 分钟</span>
              </label>
              <input type="range" min="1" max="120" step="1" value={contCfg.maxTimeMinutes}
                onChange={(e) => setContCfg(c => ({ ...c, maxTimeMinutes: Number(e.target.value) }))}
                className="w-full h-1 bg-slate-200 rounded-full appearance-none cursor-pointer accent-indigo-500" />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500 flex justify-between font-medium">
                <span>$ 预算上限</span>
                <span className="font-mono text-emerald-600 font-semibold">${contCfg.maxBudgetUsd.toFixed(2)}</span>
              </label>
              <input
                type="number"
                min="0.1"
                step="0.5"
                value={contCfg.maxBudgetUsd}
                onChange={(e) => setContCfg(c => ({ ...c, maxBudgetUsd: Math.max(0.1, Number(e.target.value)) }))}
                className="w-full bg-slate-50 border border-slate-200 text-xs text-slate-700 px-2.5 py-1.5 rounded-lg font-mono focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-400 focus:outline-none transition-all"
              />
            </div>

            <WorkingDirInput
              value={contCfg.workingDir}
              onChange={(p) => setContCfg(c => ({ ...c, workingDir: p }))}
              accent="indigo"
            />

            {contCfg.agentMode === 'claude-real' && activeRun?.claudeSessionId && (
              <p className="text-[10px] text-emerald-600 bg-emerald-50 border border-emerald-100 rounded-md px-2 py-1.5 leading-relaxed">
                ✓ 将以 <span className="font-mono">--resume</span> 复用历史会话 {activeRun.claudeSessionId.slice(0, 8)}…，Claude 会带着之前的上下文继续。
              </p>
            )}

            <div className="flex justify-end pt-1">
              <button
                onClick={() => setShowSettingsModal(false)}
                className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium px-4 py-1.5 rounded-lg transition-all cursor-pointer"
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
