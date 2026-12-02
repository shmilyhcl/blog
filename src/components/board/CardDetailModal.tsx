import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  X, Trash2, Rocket, Loader2, CheckCircle2, XCircle, Eye, Edit3, Plus, Square,
  Sparkles, ExternalLink, Send, FileText, Maximize2, Minimize2, Copy, Check,
  GitCompare, GitBranch, RefreshCw, Code2, Calendar, Clock, AlertCircle, GitCommit, ShieldCheck,
  GitPullRequest, BellRing, Box, GitFork, PauseCircle, Cpu, Layers, ShieldAlert, Folder, Globe,
  Play, Terminal
} from 'lucide-react';
import type { Board, Card, Sprint, AgentRole } from '../../types';
import { ROLE_META, type AgentNodeWithQuota } from './fleetMeta';
import { useCardDispatch } from './hooks/useCardDispatch';
import { useCardChecklist } from './hooks/useCardChecklist';
import CodeReviewPanel, { type CodeReviewReport, type CodeReviewIssue } from './CodeReviewPanel';
import PullRequestModal from './PullRequestModal';
import LarkBroadcastModal from './LarkBroadcastModal';
import DevServerModal, { type DevServerStatus } from './DevServerModal';
import WebviewPreviewModal from './WebviewPreviewModal';
const CardTerminalModal = lazy(() => import('./CardTerminalModal'));
import CardCommentsSection from './CardCommentsSection';
import ApprovalPreviewCard from '../ApprovalPreviewCard';
import { confirmDialog, showToast } from '../feedback';
import { orderSprintsForSelect, sprintOptionLabel } from './sprintHelpers';
import { ACCEPTANCE_TEMPLATES } from './acceptanceTemplates';

interface AgentInfo {
  id: string; name: string; available: boolean; deep: boolean; description: string;
}

const SENDER_TONES: Record<string, string> = {
  result: 'text-emerald-700',
  error: 'text-rose-700',
  system: 'text-slate-500',
  user: 'text-indigo-700',
  assistant: 'text-slate-800',
};

function LogList({ logs, tone, autoScroll }: { logs: Array<{ sender?: string; message?: string; timestamp?: string }>; tone?: 'error'; autoScroll?: boolean }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (autoScroll && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [logs, autoScroll]);
  if (logs.length === 0) {
    return <div className="mt-2 text-slate-400 italic text-[11px]">（无日志）</div>;
  }
  return (
    <div ref={boxRef} className="mt-2 max-h-64 overflow-auto bg-slate-900 text-slate-100 rounded p-2 font-mono text-[11px] leading-snug">
      {logs.map((l, i) => {
        const sender = l.sender ?? '';
        const color = tone === 'error' && sender === 'error' ? 'text-rose-400' : (SENDER_TONES[sender] ?? 'text-slate-300');
        return (
          <div key={i} className="flex gap-2">
            <span className="text-slate-500 w-16 flex-shrink-0">{sender || '—'}</span>
            <span className={`${color} whitespace-pre-wrap break-all flex-1`}>{l.message ?? ''}</span>
          </div>
        );
      })}
    </div>
  );
}

interface Props {
  card: Card;
  board: Board;
  sprints: Sprint[];
  allCards?: Card[];
  /** Opened via a 日志 affordance — auto-expand the run's logs (live stream
   *  while running, expanded details once finished). */
  autoOpenLogs?: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Card>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onUpdateBoard?: (patch: { working_dir?: string | null }) => Promise<void>;
  onRefreshBoard?: () => void;
}

export default function CardDetailModal({ card, board, sprints, allCards, autoOpenLogs, onClose, onSave, onDelete, onUpdateBoard, onRefreshBoard }: Props) {
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description || '');
  const [status, setStatus] = useState(card.status);
  const [priority, setPriority] = useState(card.priority);
  const [tagsText, setTagsText] = useState(card.tags.join(', '));
  const [sprintId, setSprintId] = useState(card.sprint_id || '');
  const [dependsOn, setDependsOn] = useState<string[]>(Array.isArray(card.depends_on) ? card.depends_on : []);
  const [agentRole, setAgentRole] = useState<string>(card.agent_role || '');
  const [assignedNodeId, setAssignedNodeId] = useState<string>(card.assigned_node_id || 'auto');
  const [gitBranch, setGitBranch] = useState<string>(card.git_branch || '');
  const [deployCommand, setDeployCommand] = useState<string>(card.deploy_command || '');
  const [deployTargets, setDeployTargets] = useState<Array<{ node_id: string; working_dir?: string | null; command?: string | null; check?: string | null }>>(
    Array.isArray(card.deploy_targets) ? card.deploy_targets : []
  );
  const [deployRunning, setDeployRunning] = useState(false);
  const [clarifyLoading, setClarifyLoading] = useState(false);
  const [agentNodes, setAgentNodes] = useState<AgentNodeWithQuota[]>([]);
  const [multiDecomposing, setMultiDecomposing] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [newItem, setNewItem] = useState('');
  const [logs, setLogs] = useState<Array<{ sender?: string; message?: string; timestamp?: string }> | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const { dispatch, resume, cancelQueue, agentStatus, agentSummary, runId, fetchLogs, approveRun } = useCardDispatch(board.id, card);
  const [approvalFeedback, setApprovalFeedback] = useState('');
  const { items, refresh: refreshChecklist, addItem, toggleItem, updateItem, deleteItem } = useCardChecklist(board.id, card.id);
  const [agents, setAgents] = useState<AgentInfo[]>([{ id: 'claude', name: 'Claude Code', available: true, deep: true, description: '' }]);
  const [executor, setExecutor] = useState('claude');
  const [decomposing, setDecomposing] = useState(false);
  const [decomposePlan, setDecomposePlan] = useState('');
  const [workingDirDraft, setWorkingDirDraft] = useState(board.working_dir || '');

  // Workbench drawer vs modal layout
  const [isDrawer, setIsDrawer] = useState(true);
  const [detailTab, setDetailTab] = useState<'overview' | 'execution' | 'acceptance' | 'delivery' | 'all'>(
    () => (autoOpenLogs || card.agent_status === 'awaiting_approval' ? 'execution' : 'overview')
  );

  useEffect(() => {
    if (autoOpenLogs || card.agent_status === 'awaiting_approval') {
      setDetailTab('execution');
    }
  }, [autoOpenLogs, card.agent_status]);

  // 工程目录与生命周期
  const targetDir = (card as any).run_working_dir || (card as any).execution_target?.cwd || board.working_dir || '';
  const [copiedDir, setCopiedDir] = useState(false);
  const [quickBranchInput, setQuickBranchInput] = useState('');
  const [showQuickBranchInput, setShowQuickBranchInput] = useState(false);
  const [mergingToMain, setMergingToMain] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const handleMergeToMain = async () => {
    if (!card.git_branch) return;
    const ok = await confirmDialog({
      title: '合并分支回主干并清理',
      message: `确定将分支「${card.git_branch}」合并回 main，并清理本地特性分支吗？`,
      confirmText: '确认合并',
    });
    if (!ok) return;
    setMergingToMain(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/merge-to-main`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteBranch: true }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || '合并失败');
      showToast(`已合并回 ${d.baseBranch}${d.deletedBranch ? ' 并清理分支' : ''}`, 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`合并失败: ${e?.message || e}`, 'error');
    } finally {
      setMergingToMain(false);
    }
  };

  const handleRollbackChanges = async () => {
    const ok = await confirmDialog({
      title: '一键安全回滚',
      message: '将撤销当前未提交修改，或对最新一次提交生成安全的 git revert 回滚提交（可逆）。确定继续？',
      confirmText: '确认回滚',
      danger: true,
    });
    if (!ok) return;
    setRollingBack(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/rollback`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || '回滚失败');
      showToast(d.message || '回滚成功', 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`回滚失败: ${e?.message || e}`, 'error');
    } finally {
      setRollingBack(false);
    }
  };

  const handleCopyDir = async () => {
    if (!targetDir) return;
    await navigator.clipboard.writeText(targetDir);
    setCopiedDir(true);
    setTimeout(() => setCopiedDir(false), 2000);
    showToast('已复制工程物理绝对路径', 'success');
  };

  const handleBindGitBranch = async (branchToBind: string) => {
    const trimmed = branchToBind.trim();
    if (!trimmed) return;
    setGitBranch(trimmed);
    await onSave({ git_branch: trimmed });
    setShowQuickBranchInput(false);
    showToast(`已成功关联 Git 分支: ${trimmed}`, 'success');
  };

  // Dev Server & Live Preview for Acceptance
  const [serverStatus, setServerStatus] = useState<DevServerStatus | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [showDevServerModal, setShowDevServerModal] = useState(false);
  const [showWebviewModal, setShowWebviewModal] = useState(false);
  const [showTerminalModal, setShowTerminalModal] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>('http://localhost:4001');

  const fetchDevServerStatus = useCallback(async () => {
    try {
      const q = targetDir ? `?workingDir=${encodeURIComponent(targetDir)}` : '';
      const r = await fetch(`/api/boards/${board.id}/dev-server${q}`);
      const d = await r.json();
      if (d.ok && d.status) {
        setServerStatus(d.status);
        if (d.status.url) {
          setPreviewUrl(d.status.url);
        } else if (d.status.port) {
          setPreviewUrl(`http://localhost:${d.status.port}`);
        }
      }
    } catch { /* best effort */ }
  }, [board.id, targetDir]);

  useEffect(() => {
    void fetchDevServerStatus();
    const interval = setInterval(() => { void fetchDevServerStatus(); }, 5000);
    return () => clearInterval(interval);
  }, [fetchDevServerStatus]);

  const handleStartDevServer = async () => {
    setServerLoading(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/dev-server/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingDir: targetDir }),
      });
      const d = await r.json();
      if (d.ok) {
        setServerStatus(d.status);
        if (d.status.url) setPreviewUrl(d.status.url);
        else if (d.status.port) setPreviewUrl(`http://localhost:${d.status.port}`);
        showToast('本地项目服务已启动，可开始验收', 'success');
      } else {
        showToast(d.error || '启动服务失败', 'error');
      }
    } catch (e: any) {
      showToast(e.message || '启动服务失败', 'error');
    } finally {
      setServerLoading(false);
    }
  };

  const handleStopDevServer = async () => {
    setServerLoading(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/dev-server/stop`, {
        method: 'POST',
      });
      const d = await r.json();
      if (d.ok) {
        setServerStatus(d.status);
        showToast('本地服务已停止', 'info');
      } else {
        showToast(d.error || '停止服务失败', 'error');
      }
    } catch (e: any) {
      showToast(e.message || '停止服务失败', 'error');
    } finally {
      setServerLoading(false);
    }
  };

  const handleOpenPreview = async () => {
    let currentStatus = serverStatus;
    // 如果服务未运行，则先触发启动
    if (!currentStatus || currentStatus.status !== 'running') {
      showToast('正在启动项目服务并准备预览…', 'info');
      try {
        setServerLoading(true);
        const r = await fetch(`/api/boards/${board.id}/dev-server/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workingDir: targetDir }),
        });
        const d = await r.json();
        if (d.ok && d.status) {
          currentStatus = d.status;
          setServerStatus(d.status);
        }
      } catch { /* best effort */ } finally {
        setServerLoading(false);
      }
    }
    const targetUrl = currentStatus?.url || (currentStatus?.port ? `http://localhost:${currentStatus.port}` : 'http://localhost:4001');
    setPreviewUrl(targetUrl);
    setShowWebviewModal(true);
  };
  const [writingChecklist, setWritingChecklist] = useState(false);
  const [writingReport, setWritingReport] = useState(false);
  const [showReportPreview, setShowReportPreview] = useState(false);
  const [deliveryReport, setDeliveryReport] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  // Deploy Matrix (部署矩阵): per-machine deploy steps, saved as deploy_targets
  const saveDeployTargets = async (next: Array<{ node_id: string; working_dir?: string | null; command?: string | null; check?: string | null }>) => {
    setDeployTargets(next);
    await onSave({ deploy_targets: next.length > 0 ? next : null });
  };
  const runDeployMatrix = async () => {
    setDeployRunning(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/deploy`, { method: 'POST' });
      const d = await r.json();
      if (d.ok) {
        showToast('部署矩阵执行完成：全部目标机器成功，结果已写入卡片评论', 'success');
      } else if (Array.isArray(d.results)) {
        const failed = d.results.filter((x: any) => !x.success).map((x: any) => x.node_name).join('、');
        showToast(`部署矩阵部分失败（${failed || '未知节点'}），详情见卡片评论`, 'error');
      } else {
        showToast(d.error || '部署矩阵执行失败', 'error');
      }
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`部署请求失败: ${e?.message || e}`, 'error');
    } finally {
      setDeployRunning(false);
    }
  };

  // ⑥ 拆解确认闸：确认后派发就绪子任务（DAG 依赖挡住的部分由事件驱动自动推进）
  const [confirmingDispatch, setConfirmingDispatch] = useState(false);
  const confirmDispatchChildren = async () => {
    setConfirmingDispatch(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/dispatch-children`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '确认派发失败');
      showToast(`✅ 拆解已确认：${(d.dispatchedCardIds || []).length} 张任务派发${(d.pendingCardIds || []).length > 0 ? `，${d.pendingCardIds.length} 张等依赖就绪后自动推进` : ''}`, 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`确认派发失败: ${e?.message || e}`, 'error');
    } finally {
      setConfirmingDispatch(false);
    }
  };

  // 人工终审驳回：打回 todo + 注入未达标项（进下轮目标提示）+ 记录驳回评论 + 立即重派
  const [rejecting, setRejecting] = useState(false);
  const rejectAndRedispatch = async () => {
    const ok = await confirmDialog({
      title: '人工终审驳回',
      message: '卡片将打回 todo，「人工驳回」作为未达标项注入下轮目标提示（优先处理），并记录驳回评论后立即重新派发。',
      confirmText: '驳回并重派',
    });
    if (!ok) return;
    setRejecting(true);
    try {
      await onSave({
        status: 'todo',
        agent_status: 'idle',
        agent_summary: '人工终审驳回：请对照驳回评论修正后重新交付',
        acceptance_results: [
          ...(Array.isArray(card.acceptance_results) ? card.acceptance_results : []),
          { criterion: '人工终审：驳回（原因见驳回评论）', passed: false, reason: '人工终审驳回' },
        ],
      });
      await fetch(`/api/boards/${board.id}/cards/${card.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ author: '用户', content: '人工终审驳回——请在此补充具体驳回原因（将随卡片进入下一轮）。' }),
      });
      await dispatch(executor, workingDirDraft || null, assignedNodeId);
      showToast('已驳回并重新派发；驳回项已注入下轮目标提示', 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`驳回失败: ${e?.message || e}`, 'error');
    } finally {
      setRejecting(false);
    }
  };

  // Readiness gate (就绪门): re-judge context sufficiency with comment feed
  const recheckClarify = async () => {
    setClarifyLoading(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/clarify`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '重新评估失败');
      if (d.assessment?.ready) {
        showToast('✅ 上下文已充分，解除等待；可在下次启动流水中自动拆分派发', 'success');
      } else if (d.assessment) {
        showToast(`🟡 仍需澄清（${(d.assessment.questions || []).length} 个问题已更新到卡片评论）`, 'info');
      } else {
        showToast('就绪评估暂时不可用（模型调用失败），状态未变', 'info');
      }
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`重新评估失败: ${e?.message || e}`, 'error');
    } finally {
      setClarifyLoading(false);
    }
  };

  const handleWritebackChecklist = async () => {
    setWritingChecklist(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/writeback-checklist`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || d.message || '回写待办事项失败');
      showToast(d.message || '开发事项已成功回写至外部任务', 'success');
    } catch (e: any) {
      showToast(`回写失败：${e?.message || e}`, 'error');
    } finally {
      setWritingChecklist(false);
    }
  };

  const loadDeliveryReport = async () => {
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/delivery-report`);
      const d = await r.json();
      if (r.ok && d.report) {
        setDeliveryReport(d.report);
      }
    } catch { /* best effort */ }
  };

  const handleWritebackReport = async () => {
    setWritingReport(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/writeback-report`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '回写结项报告失败');
      showToast('结项交付报告已成功回写至外部任务！', 'success');
      if (card.status !== 'done') {
        setStatus('done');
      }
    } catch (e: any) {
      showToast(`回写失败：${e?.message || e}`, 'error');
    } finally {
      setWritingReport(false);
    }
  };

  const handleCopyReport = async () => {
    if (!deliveryReport) return;
    try {
      await navigator.clipboard.writeText(deliveryReport);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
      showToast('已复制结项交付报告到剪贴板', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  // ── Tech Stack Selection Gate & Test Cases State ──────────────────────────
  const [showTestCases, setShowTestCases] = useState(true);
  const [runningTestCaseId, setRunningTestCaseId] = useState<string | null>(null);
  const [testCaseOutput, setTestCaseOutput] = useState<{ id: string; output: string; passed: boolean } | null>(null);
  const [approvingTechStack, setApprovingTechStack] = useState(false);

  const handleApproveTechStack = async () => {
    setApprovingTechStack(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/approve-tech-stack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skills: card.tech_stack_selection?.skills || [],
          architecture: card.tech_stack_selection?.architecture || '标准工程架构',
        }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '技术选型确认失败');
      showToast('技术架构选型已成功确认，工程治理 Skills 已同步落盘！', 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`选型确认失败：${e?.message || e}`, 'error');
    } finally {
      setApprovingTechStack(false);
    }
  };

  const handleRunTestCase = async (testCaseId: string) => {
    setRunningTestCaseId(testCaseId);
    setTestCaseOutput(null);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/run-test-case`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testCaseId }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '用例复现执行失败');
      setTestCaseOutput({ id: testCaseId, output: d.output || d.testCase?.actual_result || '执行完成', passed: d.passed });
      showToast(d.passed ? '用例复现验证通过！' : '用例复现执行未通过', d.passed ? 'success' : 'error');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`复现执行失败：${e?.message || e}`, 'error');
    } finally {
      setRunningTestCaseId(null);
    }
  };

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      showToast('已复制复现命令到剪贴板', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  // ── Git Remote URL & Auto-Branching ───────────────────────────────────────
  const [remoteRepoUrl, setRemoteRepoUrl] = useState(board.git_remote_url || '');
  const [showRemoteInput, setShowRemoteInput] = useState(false);
  const [bindingRemote, setBindingRemote] = useState(false);
  const [autoBranching, setAutoBranching] = useState(false);

  const handleBindRemoteRepo = async () => {
    const trimmed = remoteRepoUrl.trim();
    if (!trimmed) return;
    setBindingRemote(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/repo/bind-remote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteUrl: trimmed }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || d.message || '绑定失败');
      showToast(d.message || '已绑定远端 Git 仓库', 'success');
      setShowRemoteInput(false);
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`绑定失败：${e?.message || e}`, 'error');
    } finally {
      setBindingRemote(false);
    }
  };

  const handleAutoCreateBranch = async () => {
    setAutoBranching(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/auto-branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteUrl: remoteRepoUrl.trim() || undefined }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || d.message || '自动创建分支失败');
      if (d.branch) setGitBranch(d.branch);
      showToast(`已根据任务信息自动创建并关联分支：${d.branch}`, 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`自动创建分支失败：${e?.message || e}`, 'error');
    } finally {
      setAutoBranching(false);
    }
  };

  // ── Git Diff & Branch State ───────────────────────────────────────────────
  const [showDiff, setShowDiff] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffData, setDiffData] = useState<{
    diff: string;
    branch: string;
    filesChanged: string[];
    statusSummary: string;
    workingDir: string;
  } | null>(null);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const [currentBranch, setCurrentBranch] = useState<string>('');
  const [branchLoading, setBranchLoading] = useState(false);
  const [diffAnnotations, setDiffAnnotations] = useState<Array<{
    id: string;
    idx: number;
    file: string;
    lineNum?: number;
    code: string;
    comment: string;
  }>>([]);
  const [annotatingIdx, setAnnotatingIdx] = useState<number | null>(null);
  const [annotationDraft, setAnnotationDraft] = useState('');
  const [sendingAnnotations, setSendingAnnotations] = useState(false);

  const parseDiffLines = useCallback((diffText: string) => {
    const lines = diffText.split('\n');
    let currentFile = '';
    let newLine = 0;
    return lines.map((raw, idx) => {
      let kind: 'add' | 'del' | 'hunk' | 'meta' | 'ctx' = 'ctx';
      let lineNum: number | undefined;
      if (raw.startsWith('diff --git ')) {
        const m = raw.match(/\s+b\/(.+)$/);
        if (m) currentFile = m[1];
        kind = 'meta';
      } else if (raw.startsWith('+++ b/')) {
        currentFile = raw.slice(6);
        kind = 'meta';
      } else if (raw.startsWith('--- ') || raw.startsWith('index ') || raw.startsWith('commit ')) {
        kind = 'meta';
      } else if (raw.startsWith('@@')) {
        const m = raw.match(/\+(\d+)/);
        newLine = m ? parseInt(m[1], 10) : 1;
        kind = 'hunk';
      } else if (raw.startsWith('+')) {
        kind = 'add';
        lineNum = newLine++;
      } else if (raw.startsWith('-')) {
        kind = 'del';
      } else {
        kind = 'ctx';
        lineNum = newLine++;
      }
      return { idx, raw, file: currentFile || 'diff', lineNum, kind };
    });
  }, []);

  const submitDiffAnnotations = async (redispatch: boolean) => {
    if (diffAnnotations.length === 0) return;
    if (redispatch) {
      const ok = await confirmDialog({
        title: '打包 Diff 批注并驳回重派',
        message: `将把 ${diffAnnotations.length} 条行级代码批注写入卡片评论，并将卡片打回 todo 重新派发给 Agent 修正。`,
        confirmText: '回派修正',
      });
      if (!ok) return;
    }
    setSendingAnnotations(true);
    try {
      const markdown = [
        '### 代码 Diff 行级审查批注（请逐条修正）',
        ...diffAnnotations.map((a, i) => [
          `${i + 1}. **\`${a.file}${a.lineNum ? `:${a.lineNum}` : ''}\`**`,
          `   - 代码: \`${a.code.trim().slice(0, 140)}\``,
          `   - 批注: ${a.comment}`,
        ].join('\n')),
      ].join('\n');

      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ author: '用户', content: markdown }),
      });
      if (!r.ok) throw new Error('写入批注评论失败');

      if (redispatch) {
        const summary = diffAnnotations.map(a => `${a.file}${a.lineNum ? `:${a.lineNum}` : ''} (${a.comment})`).join('；');
        await onSave({
          status: 'todo',
          agent_status: 'idle',
          agent_summary: `Diff 行级审查驳回（${diffAnnotations.length} 处）：请对照评论逐条修正`,
          acceptance_results: [
            ...(Array.isArray(card.acceptance_results) ? card.acceptance_results : []),
            { criterion: `Diff 行级审查修正 (${diffAnnotations.length} 处)`, passed: false, reason: summary.slice(0, 300) },
          ],
        });
        await dispatch(executor, workingDirDraft || null, assignedNodeId);
        showToast(`已将 ${diffAnnotations.length} 条 Diff 批注回派给 Agent 修正`, 'success');
      } else {
        showToast(`已将 ${diffAnnotations.length} 条 Diff 批注写入卡片评论`, 'success');
      }
      setDiffAnnotations([]);
      setAnnotatingIdx(null);
      setAnnotationDraft('');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`提交批注失败: ${e?.message || e}`, 'error');
    } finally {
      setSendingAnnotations(false);
    }
  };

  const handleSendReviewIssuesToAgent = async (issues: CodeReviewIssue[]) => {
    if (issues.length === 0) return;
    const ok = await confirmDialog({
      title: '将 AI 审查问题回派 Agent',
      message: `将把选中的 ${issues.length} 条代码审查问题写入评论，并将卡片打回 todo 重新派发修正。`,
      confirmText: '回派修正',
    });
    if (!ok) return;
    try {
      const markdown = [
        '### AI Code Review 问题回派（请逐条修正）',
        ...issues.map((iss, i) => [
          `${i + 1}. **[${iss.severity.toUpperCase()}] \`${iss.file}${iss.line ? `:${iss.line}` : ''}\` — ${iss.title}**`,
          `   - 问题: ${iss.description}`,
          iss.suggestion ? `   - 建议: ${iss.suggestion}` : '',
        ].filter(Boolean).join('\n')),
      ].join('\n');

      await fetch(`/api/boards/${board.id}/cards/${card.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ author: 'CodeReview', content: markdown }),
      });
      await onSave({
        status: 'todo',
        agent_status: 'idle',
        agent_summary: `Code Review 回派修正（${issues.length} 项）`,
        acceptance_results: [
          ...(Array.isArray(card.acceptance_results) ? card.acceptance_results : []),
          { criterion: `Code Review 修正 (${issues.length} 项)`, passed: false, reason: issues.map(i => i.title).join('；').slice(0, 300) },
        ],
      });
      await dispatch(executor, workingDirDraft || null, assignedNodeId);
      showToast(`已回派 ${issues.length} 条审查问题给 Agent 修正`, 'success');
      onRefreshBoard?.();
    } catch (e: any) {
      showToast(`回派失败: ${e?.message || e}`, 'error');
    }
  };

  const loadGitBranch = useCallback(async () => {
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/git-branch`);
      const d = await r.json();
      if (r.ok && d.currentBranch) {
        setCurrentBranch(d.currentBranch);
      }
    } catch { /* best effort */ }
  }, [board.id, card.id]);

  const loadGitDiff = async () => {
    setDiffLoading(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/git-diff`);
      const d = await r.json();
      if (r.ok) {
        setDiffData(d);
        if (d.branch) setCurrentBranch(d.branch);
      } else {
        showToast(d.error || '获取代码变更失败', 'error');
      }
    } catch (e: any) {
      showToast(`获取 Diff 失败：${e?.message || e}`, 'error');
    } finally {
      setDiffLoading(false);
    }
  };

  const handleSwitchBranch = async () => {
    setBranchLoading(true);
    try {
      const defaultBranch = `feat/task-${(card.external_ref || card.id).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 30)}`;
      const branchName = window.prompt('请输入要切换或新建的 Git 分支名称：', defaultBranch);
      if (!branchName || !branchName.trim()) {
        setBranchLoading(false);
        return;
      }

      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/git-branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchName: branchName.trim() }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '切换分支失败');
      setCurrentBranch(d.branch || branchName.trim());
      showToast(d.created ? `已创建并切换到特性分支「${d.branch}」` : `已切换到分支「${d.branch}」`, 'success');
      if (showDiff) void loadGitDiff();
    } catch (e: any) {
      showToast(`分支操作失败：${e?.message || e}`, 'error');
    } finally {
      setBranchLoading(false);
    }
  };

  const handleCopyDiff = async () => {
    if (!diffData?.diff) return;
    try {
      await navigator.clipboard.writeText(diffData.diff);
      setCopiedDiff(true);
      setTimeout(() => setCopiedDiff(false), 2000);
      showToast('已复制 Diff 文本到剪贴板', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  useEffect(() => {
    loadGitBranch();
  }, [loadGitBranch]);

  // ── P1 Feature States: PR, Broadcast, Worktree Isolation ──────────────────
  const [showPRModal, setShowPRModal] = useState(false);
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [worktreePath, setWorktreePath] = useState<string | null>(null);
  const [worktreeLoading, setWorktreeLoading] = useState(false);

  const checkWorktreeStatus = useCallback(async () => {
    try {
      const r = await fetch(`/api/boards/${board.id}/worktrees`);
      const d = await r.json();
      if (r.ok && Array.isArray(d.worktrees)) {
        const found = d.worktrees.find((w: any) => w.path.endsWith(card.id));
        if (found) {
          setWorktreePath(found.path);
        } else {
          setWorktreePath(null);
        }
      }
    } catch {}
  }, [board.id, card.id]);

  useEffect(() => {
    void checkWorktreeStatus();
  }, [checkWorktreeStatus]);

  const handleToggleWorktree = async () => {
    setWorktreeLoading(true);
    try {
      if (worktreePath) {
        const ok = await confirmDialog({
          title: '清理独立沙箱？',
          message: '将移除此卡片的独立 Git Worktree 隔离目录，未提交的代码可能丢失。确定清理？',
          danger: true,
          confirmText: '清理沙箱',
        });
        if (!ok) {
          setWorktreeLoading(false);
          return;
        }
        const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/worktree`, { method: 'DELETE' });
        const d = await r.json();
        if (r.ok && d.ok) {
          setWorktreePath(null);
          showToast('已清理独立沙箱', 'success');
          void loadGitBranch();
        } else {
          showToast(d.error || '清理沙箱失败', 'error');
        }
      } else {
        const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/worktree`, { method: 'POST' });
        const d = await r.json();
        if (r.ok && d.ok) {
          setWorktreePath(d.worktreePath);
          showToast(`已建立卡片独立沙箱（分支: ${d.branch}）`, 'success');
          void loadGitBranch();
        } else {
          showToast(d.error || '创建沙箱失败', 'error');
        }
      }
    } catch (e: any) {
      showToast(`沙箱操作失败: ${e?.message || e}`, 'error');
    } finally {
      setWorktreeLoading(false);
    }
  };

  // ── Git Commit & Push ─────────────────────────────────────────────────────
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);

  const handleGenerateCommitMsg = () => {
    const rawRef = card.external_ref ? card.external_ref.split(':').pop() : '';
    const refTag = rawRef ? ` (#${rawRef})` : '';
    const doneItems = items.filter(i => i.done);
    let msg = `feat: ${card.title}${refTag}`;
    if (doneItems.length > 0) {
      msg += `\n\n${doneItems.map(i => `- [x] ${i.title}`).join('\n')}`;
    }
    setCommitMsg(msg);
  };

  const handleCommit = async (push: boolean = false) => {
    if (!commitMsg.trim()) return;
    setCommitting(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/git-commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: commitMsg.trim(), push }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '提交失败');
      showToast(push ? (d.pushed ? '已成功 Commit 并 Push 到远端！' : (d.output || '本地已提交，Push 未完成')) : '已成功在本地 Commit！', 'success');
      setCommitMsg('');
      void loadGitDiff();
    } catch (e: any) {
      showToast(`Git 提交失败：${e?.message || e}`, 'error');
    } finally {
      setCommitting(false);
    }
  };

  // ── Open In Editor ────────────────────────────────────────────────────────
  const [openingEditor, setOpeningEditor] = useState(false);

  const handleOpenEditor = async (editor: 'vscode' | 'cursor' | 'system' = 'vscode') => {
    setOpeningEditor(true);
    try {
      if (editor === 'vscode' && targetDir) {
        window.open(`vscode://file/${encodeURI(targetDir)}`, '_self');
      } else if (editor === 'cursor' && targetDir) {
        window.open(`cursor://file/${encodeURI(targetDir)}`, '_self');
      }
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/open-editor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ editor }),
      });
      const d = await r.json();
      showToast(d.message || `已在 ${editor} 中唤起工作区`, d.ok ? 'success' : 'info');
    } catch {
      showToast('唤起编辑器指令已发送', 'info');
    } finally {
      setOpeningEditor(false);
    }
  };

  // ── AI Code Review ────────────────────────────────────────────────────────
  const [showReview, setShowReview] = useState(false);
  const [reviewReport, setReviewReport] = useState<CodeReviewReport | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);

  const loadCardCodeReview = useCallback(async (triggerNew = false) => {
    setReviewLoading(true);
    try {
      const url = `/api/boards/${board.id}/cards/${card.id}/code-review`;
      const res = triggerNew
        ? await fetch(url, { method: 'POST' })
        : await fetch(url);
      const data = await res.json();
      if (data.ok && data.report) {
        setReviewReport(data.report);
      }
    } catch {}
    finally {
      setReviewLoading(false);
    }
  }, [board.id, card.id]);

  useEffect(() => {
    // Background load previous review if available
    void loadCardCodeReview(false);
  }, [loadCardCodeReview]);

  // ── Auto-sync Checklist to Feishu ─────────────────────────────────────────
  const [autoSyncChecklist, setAutoSyncChecklist] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('board_auto_sync_feishu');
      return saved !== null ? saved === 'true' : true;
    } catch { return true; }
  });
  const [syncingChecklist, setSyncingChecklist] = useState(false);
  const [lastChecklistSyncedAt, setLastChecklistSyncedAt] = useState<string | null>(null);
  const autoSyncTimerRef = useRef<NodeJS.Timeout | null>(null);

  const handleToggleChecklistItem = async (itemId: string, done: boolean) => {
    await toggleItem(itemId, done);
    if (autoSyncChecklist && card.source && card.source !== 'local') {
      if (autoSyncTimerRef.current) clearTimeout(autoSyncTimerRef.current);
      autoSyncTimerRef.current = setTimeout(async () => {
        setSyncingChecklist(true);
        try {
          const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/writeback-checklist`, { method: 'POST' });
          if (r.ok) {
            setLastChecklistSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
          }
        } catch { /* background sync */ }
        finally { setSyncingChecklist(false); }
      }, 1500);
    }
  };

  // ── Due Date State ────────────────────────────────────────────────────────
  const [dueDate, setDueDate] = useState<string>(card.due_date || '');

  const handleDueDateChange = async (newDate: string) => {
    const val = newDate ? (newDate.includes('T') ? newDate : new Date(newDate + 'T23:59:59').toISOString()) : null;
    setDueDate(val || '');
    await onSave({ due_date: val });
  };



  // Scan available local agent CLIs & distributed Agent Fleet nodes once per modal open.
  useEffect(() => {
    fetch('/api/agents').then(r => r.json()).then(d => {
      if (Array.isArray(d.agents) && d.agents.length > 0) {
        setAgents(d.agents);
        const firstAvailable = d.agents.find((a: AgentInfo) => a.available);
        if (firstAvailable) setExecutor(firstAvailable.id);
      }
    }).catch(() => { /* keep claude default */ });

    fetch('/api/agent-nodes').then(r => r.json()).then(d => {
      if (Array.isArray(d.nodes)) {
        setAgentNodes(d.nodes);
      }
    }).catch(() => {});
  }, []);

  const handleDecompose = async () => {
    setDecomposing(true);
    setDecomposePlan('');
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/decompose`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '拆解失败');
      setDecomposePlan(`实现思路：${d.plan}\n待办 ${d.todos.length} 项 / 验收标准 ${d.acceptance.length} 条（已写入子任务清单）`);
      onRefreshBoard?.(); // 拆解写入了子任务清单/验收标准——立即刷新，子任务计数不再等关闭重开
      showToast('拆解完成，已写入待办清单', 'success');
    } catch (e: any) {
      // Keep the error visible in the plan box — toasts disappear.
      setDecomposePlan(`❌ 拆解失败：${e?.message || e}\n请确认已在「设置」中配置可用的 LLM 供应商后重试。`);
      showToast(`拆解失败：${e?.message || e}`, 'error', 8000);
    } finally {
      setDecomposing(false);
    }
  };

  const handleMultiRoleDecompose = async (autoDispatchReady: boolean = false) => {
    setMultiDecomposing(true);
    setDecomposePlan('');
    try {
      const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/decompose-multi`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoDispatchReady, includeDeploy: true }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '多角色协同拆解失败');
      const created: Card[] = Array.isArray(d.createdCards) ? d.createdCards : [];
      const dispatchedCount = Array.isArray(d.autoDispatchedCardIds) ? d.autoDispatchedCardIds.length : 0;
      const summaryLines = created.map((c, idx) =>
        `${idx + 1}. ${c.title} -> 节点: ${c.assigned_node_id || 'auto'} | 分支: ${c.git_branch || 'main'}`
      );
      setDecomposePlan(
        `✨ Super-Agent 多角色协同拆卡完成（共生成 ${created.length} 张子卡片${dispatchedCount > 0 ? `，已自动并发派发 ${dispatchedCount} 张无阻塞前置卡` : ''}）：\n` +
        summaryLines.join('\n') +
        (d.apiContract ? `\n\n🤝 共享接口契约：\n${d.apiContract}` : '')
      );
      if (d.parentCard?.description) {
        setDescription(d.parentCard.description);
      }
      onRefreshBoard?.();
      showToast(`已按角色拆分为 ${created.length} 张协同子卡片（前端/后端/联调/部署）！`, 'success', 6000);
    } catch (e: any) {
      setDecomposePlan(`❌ 多角色拆解失败：${e?.message || e}`);
      showToast(`多角色拆解失败：${e?.message || e}`, 'error', 8000);
    } finally {
      setMultiDecomposing(false);
    }
  };

  const saveWorkingDir = async () => {
    if (!onUpdateBoard) return;
    const next = workingDirDraft.trim();
    if (next === (board.working_dir || '')) return;
    try {
      await onUpdateBoard({ working_dir: next || null });
      showToast(next ? '项目目录已保存' : '项目目录已清空', 'success');
    } catch (e: any) {
      showToast(`保存目录失败：${e?.message || e}`, 'error');
    }
  };

  const handleOverrideCriterion = async (criterionText: string, forcePass: boolean) => {
    const currentResults = Array.isArray(card.acceptance_results) ? [...card.acceptance_results] : [];
    const idx = currentResults.findIndex(r => r.criterion === criterionText);
    if (idx >= 0) {
      currentResults[idx] = {
        ...currentResults[idx],
        passed: forcePass,
        overridden: forcePass,
        reason: forcePass ? '人工审核放行' : '未达成',
      };
    } else {
      currentResults.push({
        criterion: criterionText,
        passed: forcePass,
        overridden: forcePass,
        reason: forcePass ? '人工审核放行' : '未达成',
      });
    }

    const allPassed = (card.acceptance || []).every(a => {
      const res = currentResults.find(r => r.criterion === a);
      return res?.passed === true;
    });

    const patch: Partial<Card> = { acceptance_results: currentResults };
    if (allPassed && card.status === 'review') {
      patch.status = 'done';
      setStatus('done');
      patch.agent_status = 'completed';
      patch.agent_summary = '人工审核放行：全部验收标准达成';
    }
    try {
      await onSave(patch);
      showToast(forcePass ? '已人工放行该标准' : '已撤销人工放行', 'success');
    } catch (err: any) {
      showToast(`更新失败：${err?.message || err}`, 'error');
    }
  };

  const handleOverrideAllAndMarkDone = async () => {
    const acceptance = card.acceptance || [];
    const newResults = acceptance.map(a => {
      const existing = card.acceptance_results?.find(r => r.criterion === a);
      return {
        criterion: a,
        passed: true,
        overridden: existing ? (!existing.passed || existing.overridden) : true,
        reason: existing?.passed ? existing.reason : '人工审核放行',
      };
    });

    const patch: Partial<Card> = {
      acceptance_results: newResults,
      status: 'done',
      agent_status: 'completed',
      agent_summary: '人工审核放行：全部验收标准达成',
    };
    setStatus('done');
    try {
      await onSave(patch);
      await refreshChecklist();
      showToast('已全部人工放行并置为 Done（开发清单已自动勾选完成）', 'success');
    } catch (err: any) {
      showToast(`操作失败：${err?.message || err}`, 'error');
    }
  };

  // ── 验收标准模板库与自定义标准 ───────────────────────────────────────────
  const [newCriterion, setNewCriterion] = useState('');
  const [showTemplateSelector, setShowTemplateSelector] = useState(false);

  const handleApplyTemplate = async (templateId: string) => {
    const tmpl = ACCEPTANCE_TEMPLATES.find(t => t.id === templateId);
    if (!tmpl) return;
    const existing = card.acceptance || [];
    const merged = Array.from(new Set([...existing, ...tmpl.criteria]));
    await onSave({ acceptance: merged });
    showToast(`已应用「${tmpl.name}」验收模板（共 ${merged.length} 条标准）`, 'success');
    setShowTemplateSelector(false);
  };

  const handleAddCriterion = async () => {
    const text = newCriterion.trim();
    if (!text) return;
    const existing = card.acceptance || [];
    if (existing.includes(text)) {
      showToast('该验收标准已存在', 'info');
      return;
    }
    const next = [...existing, text];
    await onSave({ acceptance: next });
    setNewCriterion('');
    showToast('已添加验收标准', 'success');
  };

  const handleDeleteCriterion = async (criterion: string) => {
    const existing = card.acceptance || [];
    const next = existing.filter(c => c !== criterion);
    const nextResults = (card.acceptance_results || []).filter(r => r.criterion !== criterion);
    await onSave({ acceptance: next, acceptance_results: nextResults });
  };

  // ── 自动保存：字段变更 600ms 防抖后直接 PATCH，无需"保存"按钮 ──────────────
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const lastSavedRef = useRef<string>('');
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // checklist item inline rename
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemDraft, setItemDraft] = useState('');

  const buildPayload = () => ({
    title: title.trim() || card.title,
    description: description || null,
    status,
    priority,
    sprint_id: sprintId || null,
    tags: tagsText.split(',').map(t => t.trim()).filter(Boolean),
  });

  useEffect(() => {
    const payload = buildPayload();
    const serialized = JSON.stringify(payload);
    if (!lastSavedRef.current) {
      // First render: baseline = current field values, nothing to save yet.
      lastSavedRef.current = serialized;
      return;
    }
    if (serialized === lastSavedRef.current) return;
    setSaveState('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        await onSave(payload);
        lastSavedRef.current = serialized;
        setSaveState('saved');
        setTimeout(() => setSaveState(v => (v === 'saved' ? 'idle' : v)), 1600);
      } catch (err: any) {
        setSaveState('error');
        showToast(`自动保存失败：${err?.message || err}`, 'error', 8000);
      }
    }, 600);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, description, status, priority, tagsText, sprintId]);

  const commitItemRename = (itemId: string, original: string) => {
    setEditingItemId(null);
    const next = itemDraft.trim();
    if (!next || next === original) return;
    updateItem(itemId, { title: next }).catch((err: any) =>
      showToast(`重命名失败：${err?.message || err}`, 'error'));
  };


  const handleDelete = async () => {
    const ok = await confirmDialog({
      title: '删除卡片？',
      message: `「${card.title}」将被删除，不可恢复。`,
      danger: true,
      confirmText: '删除',
    });
    if (!ok) return;
    try {
      await onDelete(card.id);
      showToast('卡片已删除', 'success');
    } catch (err: any) {
      showToast(`删除失败：${err?.message || err}`, 'error');
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItem.trim()) return;
    await addItem(newItem.trim());
    setNewItem('');
  };

  const handleToggleLogs = async (open: boolean) => {
    if (open && logs === null && !logsLoading) {
      setLogsLoading(true);
      const result = await fetchLogs();
      setLogs(result ?? []);
      setLogsLoading(false);
    }
  };

  // ── Live run logs ─────────────────────────────────────────────────────────
  // While the run is executing, poll its log stream so the modal shows
  // progress instead of a black box; once the run leaves `running`, the last
  // live snapshot seeds the finished-state details section (no refetch).
  const [liveLogs, setLiveLogs] = useState<Array<{ sender?: string; message?: string; timestamp?: string }> | null>(null);
  useEffect(() => {
    if (agentStatus !== 'running') return;
    let alive = true;
    const tick = async () => {
      const ls = await fetchLogs();
      if (alive && ls) setLiveLogs(ls);
    };
    void tick();
    const timer = setInterval(tick, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [agentStatus, fetchLogs]);

  useEffect(() => {
    if (agentStatus !== 'running' && liveLogs) {
      setLogs(prev => prev ?? liveLogs);
    }
  }, [agentStatus, liveLogs]);

  // 日志 affordance entry: auto-expand the finished-state details (running
  // state renders the live stream unconditionally, nothing to expand).
  const completedDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const failedDetailsRef = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    if (!autoOpenLogs) return;
    if (agentStatus !== 'completed' && agentStatus !== 'failed') return;
    const el = agentStatus === 'failed' ? failedDetailsRef.current : completedDetailsRef.current;
    if (el && !el.open) {
      el.open = true;
      void handleToggleLogs(true);
    }
  }, [autoOpenLogs, agentStatus]);

  const doneCount = items.filter(i => i.done).length;

  return (
    <div
      className={isDrawer
        ? "fixed inset-0 z-50 overflow-hidden"
        : "fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4"}
      onClick={onClose}
    >
      {isDrawer && (
        <div className="absolute inset-0 bg-slate-900/15 backdrop-blur-[1px] transition-opacity" />
      )}
      <div
        className={isDrawer
          ? "absolute inset-y-0 right-0 w-[640px] max-w-[95vw] bg-white shadow-2xl flex flex-col border-l border-slate-200 animate-in slide-in-from-right duration-200"
          : "bg-white rounded-lg shadow-xl w-[720px] max-h-[88vh] overflow-hidden flex flex-col"}
        onClick={e => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/80 sticky top-0 z-10">
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <input
              value={title} onChange={e => setTitle(e.target.value)}
              className="flex-1 font-semibold text-slate-900 outline-none bg-transparent text-base truncate focus:text-indigo-900"
              placeholder="卡片标题"
            />
            {card.source && card.source !== 'local' && (
              <span className="flex-shrink-0 inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-medium">
                <span>{card.source.includes('feishu') || (card.external_url || '').includes('feishu') ? '飞书任务' : (card.source.includes('github') ? 'GitHub' : '外部')}</span>
                {card.external_ref && <span className="opacity-70 font-mono">{card.external_ref.split(':').pop()}</span>}
                {card.external_url && (
                  <a
                    href={card.external_url}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-blue-900 ml-0.5"
                    title="在浏览器新标签页打开外部任务"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </span>
            )}
            <div className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-700 flex-shrink-0">
              <GitBranch className="w-3 h-3 text-indigo-600" />
              <span className="font-mono font-medium max-w-[120px] truncate" title={`当前 Git 分支：${currentBranch || '读取中…'}`}>
                {currentBranch || 'git'}
              </span>
              <button
                type="button"
                onClick={handleSwitchBranch}
                disabled={branchLoading}
                className="hover:text-indigo-600 ml-0.5 underline cursor-pointer text-[10px]"
                title="切换或创建此任务的专属特性分支"
              >
                {branchLoading ? '…' : '切换'}
              </button>
            </div>
            <div className={`flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border flex-shrink-0 ${
              worktreePath ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-slate-100 border-slate-200 text-slate-700'
            }`}>
              <Box className="w-3 h-3 text-amber-600" />
              <span className="font-medium" title={worktreePath ? `独立沙箱已启用: ${worktreePath}` : '当前使用主工作区'}>
                {worktreePath ? '独立沙箱' : '主目录'}
              </span>
              <button
                type="button"
                onClick={handleToggleWorktree}
                disabled={worktreeLoading}
                className="hover:text-amber-800 ml-0.5 underline cursor-pointer text-[10px]"
                title={worktreePath ? '释放并清理当前卡片的独立 Git Worktree 沙箱' : '为此卡片创建独立的 Git Worktree 沙箱环境，避免并发代码修改冲突'}
              >
                {worktreeLoading ? '…' : (worktreePath ? '释放' : '沙箱隔离')}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {saveState === 'saving' && (
              <span className="text-[11px] text-slate-400 flex items-center gap-1 mr-1">
                <Loader2 className="w-3 h-3 animate-spin" /> 保存中
              </span>
            )}
            {saveState === 'saved' && (
              <span className="text-[11px] text-emerald-600 font-medium mr-1">
                已自动保存
              </span>
            )}
            <button
              onClick={() => setIsDrawer(v => !v)}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200 transition-colors"
              title={isDrawer ? '切换为居中窗口' : '切换为右侧工作台抽屉'}
            >
              {isDrawer ? <Maximize2 className="w-4 h-4" /> : <Minimize2 className="w-4 h-4" />}
            </button>
            <button
              onClick={handleDelete}
              className="p-1.5 text-rose-500 hover:text-rose-700 rounded hover:bg-rose-50 transition-colors"
              title="删除卡片"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200 transition-colors"
              title="关闭 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* 综合研发工作流快捷操作栏 */}
        <div className="px-4 py-2 border-b border-slate-200 bg-slate-100/70 flex items-center gap-2 flex-wrap text-xs">
          <button
            onClick={handleDecompose}
            disabled={decomposing}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-teal-50 border border-teal-300 text-teal-700 hover:bg-teal-100 disabled:opacity-50 font-medium transition-colors shadow-xs"
            title="通过 LLM 智能拆解任务为待办清单和验收标准"
          >
            {decomposing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-teal-600" />}
            <span>{decomposing ? '拆解中…' : 'AI 拆解事项'}</span>
          </button>

          {card.source && card.source !== 'local' && (
            <button
              onClick={handleWritebackChecklist}
              disabled={writingChecklist || items.length === 0}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-blue-50 border border-blue-300 text-blue-700 hover:bg-blue-100 disabled:opacity-50 font-medium transition-colors shadow-xs"
              title="将已拆解的待办事项与验收标准回写到飞书/外部任务"
            >
              {writingChecklist ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5 text-blue-600" />}
              <span>{writingChecklist ? '回写中…' : '回写待办到外部'}</span>
            </button>
          )}

          <button
            onClick={() => {
              if (!showDiff) void loadGitDiff();
              setShowDiff(v => !v);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded border font-medium transition-colors shadow-xs ${
              showDiff
                ? 'bg-indigo-100 border-indigo-400 text-indigo-800'
                : 'bg-indigo-50 border-indigo-300 text-indigo-700 hover:bg-indigo-100'
            }`}
            title="在看板内直接查看本次任务产生的代码变更 (Git Diff)"
          >
            <GitCompare className="w-3.5 h-3.5 text-indigo-600" />
            <span>代码变更 (Diff)</span>
          </button>

          <button
            onClick={() => setShowTerminalModal(true)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded border bg-slate-900 border-slate-700 text-emerald-300 hover:bg-slate-800 font-medium transition-colors shadow-xs cursor-pointer"
            title="打开交互式 Web PTY 终端，自动进入卡片工作目录 / worktree"
          >
            <Terminal className="w-3.5 h-3.5 text-emerald-400" />
            <span>终端接管</span>
          </button>

          <button
            onClick={() => {
              if (!showReportPreview) void loadDeliveryReport();
              setShowReportPreview(v => !v);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded border font-medium transition-colors shadow-xs ${
              showReportPreview
                ? 'bg-purple-100 border-purple-400 text-purple-800'
                : 'bg-purple-50 border-purple-300 text-purple-700 hover:bg-purple-100'
            }`}
            title="查看完整研发结项交付报告（含提交、测试输出与完成度）"
          >
            <FileText className="w-3.5 h-3.5 text-purple-600" />
            <span>结项交付报告</span>
          </button>

          <button
            onClick={() => {
              if (!showReview) void loadCardCodeReview(false);
              setShowReview(v => !v);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded border font-medium transition-colors shadow-xs ${
              showReview
                ? 'bg-purple-100 border-purple-400 text-purple-800'
                : 'bg-purple-50 border-purple-300 text-purple-700 hover:bg-purple-100'
            }`}
            title="由 AI 架构师审查本次代码变更的安全隐患、逻辑Bug与代码质量"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-purple-600" />
            <span>AI 代码审查</span>
            {reviewReport && (
              <span className={`text-[10px] px-1 rounded-full font-bold ${
                reviewReport.passed ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
              }`}>
                {reviewReport.score}分
              </span>
            )}
          </button>

          <button
            onClick={() => setShowPRModal(true)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-indigo-50 border border-indigo-300 text-indigo-700 hover:bg-indigo-100 font-medium transition-colors shadow-xs"
            title="生成结构化 Pull Request / Merge Request 描述并跳转远端对比页面"
          >
            <GitPullRequest className="w-3.5 h-3.5 text-indigo-600" />
            <span>生成 PR</span>
          </button>

          <button
            onClick={() => setShowBroadcastModal(true)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-blue-50 border border-blue-300 text-blue-700 hover:bg-blue-100 font-medium transition-colors shadow-xs"
            title="向飞书项目群推送富文本互动卡片，同步研发进展"
          >
            <BellRing className="w-3.5 h-3.5 text-blue-600" />
            <span>飞书播报</span>
          </button>

          {/* Editor Action Buttons */}
          <div className="flex items-center gap-1 border-l border-slate-300 pl-2 ml-1">
            <span className="text-[10px] text-slate-500 font-medium">IDE:</span>
            <button
              type="button"
              onClick={() => handleOpenEditor('vscode')}
              disabled={openingEditor}
              className="flex items-center gap-1 px-2 py-1 rounded bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 font-medium transition-colors shadow-xs"
              title="在本地 VS Code 中打开当前工作目录"
            >
              {openingEditor ? <Loader2 className="w-3 h-3 animate-spin" /> : <Code2 className="w-3 h-3 text-blue-600" />}
              <span>VS Code</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenEditor('cursor')}
              disabled={openingEditor}
              className="flex items-center gap-1 px-2 py-1 rounded bg-slate-50 border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium transition-colors shadow-xs"
              title="在本地 Cursor 编辑器中打开当前工作目录"
            >
              <Code2 className="w-3 h-3 text-purple-600" />
              <span>Cursor</span>
            </button>
          </div>

          {(card.acceptance_results || []).some(r => !r.passed) && (
            <button
              type="button"
              onClick={handleOverrideAllAndMarkDone}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-50 border border-emerald-300 text-emerald-700 hover:bg-emerald-100 font-medium transition-colors shadow-xs ml-auto"
              title="人工放行所有标准并将卡片置为 Done（自动回写外部任务）"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>人工放行结项</span>
            </button>
          )}
        </div>

        {showReportPreview && (
          <div className="m-4 p-3 bg-purple-50/70 border border-purple-200 rounded-lg text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-purple-900 flex items-center gap-1">
                <FileText className="w-3.5 h-3.5 text-purple-600" />
                研发交付结项报告预览
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyReport}
                  className="text-[11px] text-purple-700 hover:text-purple-900 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-purple-100"
                >
                  {copiedReport ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedReport ? '已复制' : '复制文本'}</span>
                </button>
                {card.source && card.source !== 'local' && (
                  <button
                    type="button"
                    onClick={handleWritebackReport}
                    disabled={writingReport}
                    className="text-[11px] bg-purple-600 text-white hover:bg-purple-700 px-2 py-0.5 rounded font-medium disabled:opacity-50 flex items-center gap-1"
                  >
                    {writingReport ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                    <span>回写到外部源</span>
                  </button>
                )}
              </div>
            </div>
            {deliveryReport ? (
              <div className="bg-white border border-purple-100 rounded p-2.5 font-mono text-[11px] text-slate-800 whitespace-pre-wrap max-h-48 overflow-y-auto leading-relaxed">
                {deliveryReport}
              </div>
            ) : (
              <div className="text-slate-400 italic py-2">生成交付报告中…</div>
            )}
          </div>
        )}

        {showReview && (
          <div className="m-4 p-4 bg-white border border-purple-200 rounded-xl text-xs space-y-3 shadow-md">
            <div className="flex items-center justify-between border-b border-purple-100 pb-2">
              <span className="font-semibold text-purple-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-purple-600" />
                AI 代码审查与质量门禁 (Code Review Gate)
              </span>
              <button
                type="button"
                onClick={() => setShowReview(false)}
                className="text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
              >
                收起
              </button>
            </div>
            <CodeReviewPanel
              boardId={board.id}
              cardId={card.id}
              report={reviewReport}
              onRefreshReview={() => loadCardCodeReview(true)}
              isReviewing={reviewLoading}
              onSendIssuesToAgent={handleSendReviewIssuesToAgent}
            />
          </div>
        )}

        {showDiff && (
          <div className="m-4 p-3 bg-slate-900 text-slate-100 border border-slate-800 rounded-lg text-xs space-y-2 shadow-md">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-indigo-400 flex items-center gap-1.5">
                  <GitCompare className="w-3.5 h-3.5" />
                  代码变更 (Git Diff)
                </span>
                {diffData?.branch && (
                  <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-slate-800 text-indigo-300 font-mono">
                    <GitBranch className="w-2.5 h-2.5" /> {diffData.branch}
                  </span>
                )}
                {diffData?.statusSummary && (
                  <span className="text-[10px] text-slate-400">
                    ({diffData.statusSummary})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={loadGitDiff}
                  disabled={diffLoading}
                  className="text-[11px] text-slate-400 hover:text-slate-200 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-800 transition-colors"
                  title="重新拉取最新 Diff"
                >
                  <RefreshCw className={`w-3 h-3 ${diffLoading ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyDiff}
                  disabled={!diffData?.diff}
                  className="text-[11px] text-slate-400 hover:text-slate-200 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-800 transition-colors"
                >
                  {copiedDiff ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedDiff ? '已复制' : '复制 Diff'}</span>
                </button>
              </div>
            </div>

            {diffData?.filesChanged && diffData.filesChanged.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-slate-400 text-[10px]">变更文件 ({diffData.filesChanged.length}):</span>
                {diffData.filesChanged.slice(0, 10).map((f, idx) => (
                  <span key={idx} className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    {f}
                  </span>
                ))}
                {diffData.filesChanged.length > 10 && (
                  <span className="text-slate-500 text-[10px]">+{diffData.filesChanged.length - 10} 更多</span>
                )}
              </div>
            )}

            {diffLoading ? (
              <div className="py-6 text-center text-slate-400 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                <span>分析 Git 代码改动中…</span>
              </div>
            ) : diffData?.diff ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>悬停代码行点击 <code className="text-amber-300">+ 批注</code> 可添加行级审查意见</span>
                  {diffAnnotations.length > 0 && (
                    <div className="flex items-center gap-2">
                      <span className="text-amber-300 font-medium">已批注 {diffAnnotations.length} 处</span>
                      <button
                        type="button"
                        onClick={() => setDiffAnnotations([])}
                        className="text-slate-400 hover:text-slate-200 underline cursor-pointer"
                      >
                        清空
                      </button>
                      <button
                        type="button"
                        disabled={sendingAnnotations}
                        onClick={() => void submitDiffAnnotations(false)}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer disabled:opacity-50"
                      >
                        仅存评论
                      </button>
                      <button
                        type="button"
                        disabled={sendingAnnotations}
                        onClick={() => void submitDiffAnnotations(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Send className="w-3 h-3" />
                        <span>{sendingAnnotations ? '回派中...' : '打包批注并驳回重派'}</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded p-2 font-mono text-[11px] max-h-72 overflow-auto leading-relaxed select-text">
                  {parseDiffLines(diffData.diff).map((item) => {
                    let lineClass = 'text-slate-300';
                    if (item.kind === 'add') {
                      lineClass = 'text-emerald-400 bg-emerald-950/40';
                    } else if (item.kind === 'del') {
                      lineClass = 'text-rose-400 bg-rose-950/40';
                    } else if (item.kind === 'hunk') {
                      lineClass = 'text-indigo-400 font-semibold bg-indigo-950/50 my-0.5';
                    } else if (item.kind === 'meta') {
                      lineClass = 'text-amber-300/80 font-bold';
                    }
                    const canAnnotate = item.kind === 'add' || item.kind === 'del' || item.kind === 'ctx';
                    const lineAnns = diffAnnotations.filter(a => a.idx === item.idx);
                    const isEditing = annotatingIdx === item.idx;

                    return (
                      <div key={item.idx}>
                        <div className={`group flex items-start justify-between gap-2 px-1 rounded-xs hover:bg-slate-800/50 ${lineClass}`}>
                          <div className="flex items-start gap-2 min-w-0 flex-1">
                            <span className="w-8 shrink-0 text-right text-[10px] text-slate-600 select-none">
                              {item.lineNum ?? ''}
                            </span>
                            <span className="whitespace-pre-wrap break-all flex-1">
                              {item.raw || ' '}
                            </span>
                          </div>
                          {canAnnotate && (
                            <button
                              type="button"
                              onClick={() => {
                                setAnnotatingIdx(isEditing ? null : item.idx);
                                setAnnotationDraft('');
                              }}
                              className="opacity-0 group-hover:opacity-100 shrink-0 text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border border-amber-500/30 transition-opacity cursor-pointer"
                            >
                              + 批注
                            </button>
                          )}
                        </div>

                        {lineAnns.map(ann => (
                          <div key={ann.id} className="ml-9 my-1 px-2.5 py-1.5 rounded bg-amber-950/60 border border-amber-600/40 text-amber-100 flex items-start justify-between gap-2 text-[11px]">
                            <div>
                              <span className="text-[10px] text-amber-400 font-semibold mr-1.5">
                                [{ann.file}{ann.lineNum ? `:${ann.lineNum}` : ''}]
                              </span>
                              <span>{ann.comment}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setDiffAnnotations(prev => prev.filter(x => x.id !== ann.id))}
                              className="text-amber-400 hover:text-amber-200 shrink-0 cursor-pointer"
                              title="删除此批注"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}

                        {isEditing && (
                          <div className="ml-9 my-1 p-2 rounded bg-slate-900 border border-indigo-500/50 flex items-center gap-2">
                            <input
                              type="text"
                              autoFocus
                              value={annotationDraft}
                              onChange={e => setAnnotationDraft(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter' && annotationDraft.trim()) {
                                  setDiffAnnotations(prev => [
                                    ...prev,
                                    {
                                      id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                      idx: item.idx,
                                      file: item.file,
                                      lineNum: item.lineNum,
                                      code: item.raw,
                                      comment: annotationDraft.trim(),
                                    },
                                  ]);
                                  setAnnotatingIdx(null);
                                  setAnnotationDraft('');
                                } else if (e.key === 'Escape') {
                                  setAnnotatingIdx(null);
                                }
                              }}
                              placeholder={`针对 ${item.file}${item.lineNum ? `:${item.lineNum}` : ''} 输入修改意见，回车保存…`}
                              className="flex-1 bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-indigo-400"
                            />
                            <button
                              type="button"
                              disabled={!annotationDraft.trim()}
                              onClick={() => {
                                if (!annotationDraft.trim()) return;
                                setDiffAnnotations(prev => [
                                  ...prev,
                                  {
                                    id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                    idx: item.idx,
                                    file: item.file,
                                    lineNum: item.lineNum,
                                    code: item.raw,
                                    comment: annotationDraft.trim(),
                                  },
                                ]);
                                setAnnotatingIdx(null);
                                setAnnotationDraft('');
                              }}
                              className="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-[10px] font-medium cursor-pointer"
                            >
                              添加
                            </button>
                            <button
                              type="button"
                              onClick={() => setAnnotatingIdx(null)}
                              className="px-1.5 py-1 text-slate-400 hover:text-slate-200 text-[10px] cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="text-slate-400 italic py-2">暂无代码改动</div>
            )}

            {/* Git Commit & Push Controls */}
            <div className="mt-3 pt-3 border-t border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                  <GitCommit className="w-3.5 h-3.5 text-emerald-400" />
                  一键提交与推送 (Commit & Push)
                </span>
                <button
                  type="button"
                  onClick={handleGenerateCommitMsg}
                  className="text-[10px] text-indigo-400 hover:text-indigo-300 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-800 transition-colors cursor-pointer"
                  title="根据任务标题与已勾选事项自动生成规范提交信息"
                >
                  <Sparkles className="w-3 h-3 text-indigo-400" />
                  <span>智能生成 Message</span>
                </button>
              </div>
              <textarea
                value={commitMsg}
                onChange={e => setCommitMsg(e.target.value)}
                rows={2}
                placeholder="输入 Commit 提交信息（如 feat: 完成事项拆解与测试），或点击右上角智能生成…"
                className="w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => handleCommit(false)}
                  disabled={committing || !commitMsg.trim()}
                  className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-50 rounded text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="执行 git commit 本地保存"
                >
                  {committing ? <Loader2 className="w-3 h-3 animate-spin" /> : <GitCommit className="w-3 h-3 text-slate-400" />}
                  <span>本地 Commit</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCommit(true)}
                  disabled={committing || !commitMsg.trim()}
                  className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 rounded text-xs font-medium flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
                  title="执行 git commit 并推送到远端 Git 仓库"
                >
                  {committing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                  <span>Commit & Push</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Sticky 4-Tab Bar for Card Details */}
        <div className="px-4 py-2 border-b border-slate-200 bg-white flex items-center gap-1.5 overflow-x-auto shrink-0">
          {([
            { id: 'overview', label: '概览 & 清单', badge: items.length > 0 ? `${doneCount}/${items.length}` : undefined },
            { id: 'execution', label: '执行 & 审批', badge: agentStatus === 'awaiting_approval' ? '待审批' : agentStatus === 'running' ? '运行中' : undefined, alert: agentStatus === 'awaiting_approval' || agentStatus === 'failed' },
            { id: 'acceptance', label: '验收 & 用例', badge: (card.acceptance?.length ?? 0) > 0 ? `${(card.acceptance_results || []).filter(r => r.passed).length}/${card.acceptance.length}` : undefined },
            { id: 'delivery', label: '交付 & 部署', badge: card.git_branch ? 'Git' : undefined },
            { id: 'all', label: '全部展开' },
          ] as const).map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => setDetailTab(t.id)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-all ${
                detailTab === t.id
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
              }`}
            >
              <span>{t.label}</span>
              {'badge' in t && t.badge && (
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                  detailTab === t.id
                    ? 'bg-white/25 text-white'
                    : ('alert' in t && t.alert)
                    ? 'bg-amber-200 text-amber-900 font-bold'
                    : 'bg-white text-slate-600'
                }`}>
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="p-4 flex flex-col gap-3 overflow-y-auto">
          {/* 研发全生命周期与交付验收看板 (Engineering Lifecycle & Delivery Acceptance) */}
          <div className={`p-3.5 bg-gradient-to-r from-slate-50 via-indigo-50/40 to-purple-50/40 border border-slate-200 rounded-xl space-y-2.5 shadow-2xs ${(detailTab === 'delivery' || detailTab === 'all') ? '' : 'hidden'}`}>
            <div className="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-slate-200/80">
              <span className="font-semibold text-slate-800 text-xs flex items-center gap-1.5">
                <Box className="w-4 h-4 text-indigo-600" />
                研发全生命周期交付与验收看板
              </span>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-slate-500">
                  生命周期: 需求对齐 → 架构拆解 → Agent编码 → Git版本管理 → 人工验收 → 结项回写
                </span>
              </div>
            </div>

            {/* 1. 工程物理路径与快速打开 */}
            <div className="flex items-center justify-between gap-2 flex-wrap text-xs bg-white/95 p-2.5 rounded-lg border border-slate-200/70">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <Folder className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="text-[11px] font-medium text-slate-500 shrink-0">工程绝对路径:</span>
                <span
                  className="font-mono text-[11px] text-slate-800 truncate bg-slate-50 px-2 py-0.5 rounded border border-slate-200 select-all"
                  title={targetDir || '暂未创建本地工作目录'}
                >
                  {targetDir || '（暂无物理目录）'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {targetDir && (
                  <button
                    type="button"
                    onClick={handleCopyDir}
                    className="flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900 px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 transition-colors"
                    title="复制绝对路径到剪贴板"
                  >
                    {copiedDir ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedDir ? '已复制' : '复制路径'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenEditor('vscode')}
                  disabled={openingEditor || !targetDir}
                  className="flex items-center gap-1 text-[11px] text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 px-2 py-0.5 rounded font-medium transition-colors"
                  title="在本地 VS Code 中打开代码"
                >
                  <Code2 className="w-3 h-3 text-blue-600" />
                  <span>VS Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenEditor('cursor')}
                  disabled={openingEditor || !targetDir}
                  className="flex items-center gap-1 text-[11px] text-purple-700 bg-purple-50 border border-purple-200 hover:bg-purple-100 px-2 py-0.5 rounded font-medium transition-colors"
                  title="在本地 Cursor 编辑器中打开代码"
                >
                  <Code2 className="w-3 h-3 text-purple-600" />
                  <span>Cursor</span>
                </button>
              </div>
            </div>

            {/* 2. Git 生命周期、远端仓库与自动分支关联 */}
            <div className="space-y-2 text-xs bg-white/95 p-2.5 rounded-lg border border-slate-200/70">
              {/* Git 远端仓库路径 */}
              <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 pb-2">
                <div className="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
                  <GitFork className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                  <span className="text-[11px] font-medium text-slate-500 shrink-0">Git 仓库路径:</span>
                  {board.git_remote_url && !showRemoteInput ? (
                    <div className="flex items-center gap-1.5 min-w-0">
                      <a
                        href={board.git_remote_url.replace(/\.git$/, '')}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-[11px] text-purple-700 hover:underline truncate bg-purple-50 px-2 py-0.5 rounded border border-purple-200"
                        title={board.git_remote_url}
                      >
                        {board.git_remote_url}
                      </a>
                      <button
                        type="button"
                        onClick={() => { setRemoteRepoUrl(board.git_remote_url || ''); setShowRemoteInput(true); }}
                        className="text-[10px] text-slate-400 hover:text-slate-700 px-1"
                        title="修改远端仓库地址"
                      >
                        修改
                      </button>
                    </div>
                  ) : showRemoteInput ? (
                    <div className="flex items-center gap-1 flex-1 min-w-[260px]">
                      <input
                        value={remoteRepoUrl}
                        onChange={e => setRemoteRepoUrl(e.target.value)}
                        placeholder="输入 Git 路径，如 https://github.com/shmilyhcl/blog.git"
                        className="font-mono text-[11px] px-2 py-0.5 border border-purple-300 rounded bg-white flex-1"
                      />
                      <button
                        type="button"
                        onClick={handleBindRemoteRepo}
                        disabled={bindingRemote || !remoteRepoUrl.trim()}
                        className="text-[11px] bg-purple-600 text-white px-2 py-0.5 rounded font-medium hover:bg-purple-700 disabled:opacity-50"
                      >
                        {bindingRemote ? '绑定中…' : '保存并关联'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowRemoteInput(false)}
                        className="text-[11px] text-slate-400 hover:text-slate-600 px-1 py-0.5"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400 italic">未配置远端 Git 路径</span>
                      <button
                        type="button"
                        onClick={() => { setRemoteRepoUrl(''); setShowRemoteInput(true); }}
                        className="text-[11px] text-purple-600 hover:text-purple-800 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded font-medium hover:bg-purple-100 transition-colors"
                      >
                        + 绑定 Git 仓库路径
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Git 分支关联 */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <GitBranch className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="text-[11px] font-medium text-slate-500 shrink-0">Git 分支:</span>
                  {card.git_branch ? (
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded font-semibold">
                      {card.git_branch}
                    </span>
                  ) : (
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 text-amber-500" />
                        未关联 Git 分支（接到任务将自动创建语义化分支）
                      </span>
                      <button
                        type="button"
                        onClick={handleAutoCreateBranch}
                        disabled={autoBranching}
                        className="text-[11px] text-white bg-indigo-600 hover:bg-indigo-700 px-2.5 py-0.5 rounded font-medium transition-colors flex items-center gap-1 shadow-2xs cursor-pointer disabled:opacity-50"
                        title="根据当前任务标题与角色自动生成并切换 Git 分支"
                      >
                        {autoBranching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                        <span>自动创建分支</span>
                      </button>
                      {!showQuickBranchInput ? (
                        <button
                          type="button"
                          onClick={() => {
                            const autoName = `feat/card-${card.id.replace(/^card_/, '').slice(0, 8)}`;
                            setQuickBranchInput(autoName);
                            setShowQuickBranchInput(true);
                          }}
                          className="text-[11px] text-indigo-600 hover:text-indigo-800 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded font-medium hover:bg-indigo-100 transition-colors"
                        >
                          手动指定
                        </button>
                      ) : (
                        <div className="flex items-center gap-1">
                          <input
                            value={quickBranchInput}
                            onChange={e => setQuickBranchInput(e.target.value)}
                            placeholder="分支名如 feat/blog-system"
                            className="font-mono text-[11px] px-2 py-0.5 border border-indigo-300 rounded bg-white w-48"
                          />
                          <button
                            type="button"
                            onClick={() => handleBindGitBranch(quickBranchInput)}
                            className="text-[11px] bg-indigo-600 text-white px-2 py-0.5 rounded font-medium hover:bg-indigo-700"
                          >
                            确认关联
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowQuickBranchInput(false)}
                            className="text-[11px] text-slate-400 hover:text-slate-600 px-1 py-0.5"
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!showDiff) void loadGitDiff();
                      setShowDiff(v => !v);
                    }}
                    className="text-[11px] text-indigo-700 hover:underline flex items-center gap-1"
                  >
                    <GitCompare className="w-3 h-3" />
                    <span>代码变更 (Diff)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPRModal(true)}
                    className="text-[11px] text-indigo-700 hover:underline flex items-center gap-1"
                  >
                    <GitPullRequest className="w-3 h-3" />
                    <span>生成 PR</span>
                  </button>
                  {card.git_branch && card.git_branch !== 'main' && card.git_branch !== 'master' && (
                    <button
                      type="button"
                      disabled={mergingToMain}
                      onClick={() => void handleMergeToMain()}
                      className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 px-2 py-0.5 rounded font-medium disabled:opacity-50 cursor-pointer"
                      title="将当前特性分支合并回 main 并清理本地分支"
                    >
                      {mergingToMain ? '合并中…' : '合并回 main'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={rollingBack}
                    onClick={() => void handleRollbackChanges()}
                    className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 px-2 py-0.5 rounded font-medium disabled:opacity-50 cursor-pointer"
                    title="安全回滚本轮最新提交或未提交改动"
                  >
                    {rollingBack ? '回滚中…' : '一键回滚'}
                  </button>
                </div>
              </div>
            </div>

            {/* 3. 本地服务运行与实时便捷验收 */}
            <div className="flex items-center justify-between gap-2 flex-wrap text-xs bg-white/95 p-2.5 rounded-lg border border-slate-200/70">
              <div className="flex items-center gap-2 flex-wrap">
                <Globe className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="text-[11px] font-medium text-slate-500 shrink-0">服务状态:</span>

                {/* 状态指示徽章 */}
                {serverStatus?.status === 'running' ? (
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      运行中 {serverStatus.port ? `:${serverStatus.port}` : ''}
                    </span>
                    {serverStatus.url && (
                      <a
                        href={serverStatus.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-mono text-indigo-600 hover:text-indigo-800 underline font-semibold"
                        title="在独立浏览器标签页打开项目网页"
                      >
                        <span>{serverStatus.url}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                ) : serverStatus?.status === 'starting' ? (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                    启动中…
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                    未运行
                  </span>
                )}

                {/* 控制按钮：启动 / 停止 */}
                {serverStatus?.status === 'running' ? (
                  <button
                    type="button"
                    onClick={handleStopDevServer}
                    disabled={serverLoading}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-rose-50 border border-rose-300 text-rose-700 hover:bg-rose-100 font-medium text-[11px] transition-colors shadow-2xs cursor-pointer"
                    title="停止本地 Dev Server"
                  >
                    {serverLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Square className="w-3 h-3 text-rose-600 fill-rose-600" />}
                    <span>停止服务</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartDevServer}
                    disabled={serverLoading || !targetDir}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-[11px] transition-colors shadow-2xs cursor-pointer disabled:opacity-50"
                    title="在此工程目录下启动本地 Dev Server 供人工快速验收"
                  >
                    {serverLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 text-white fill-white" />}
                    <span>启动服务验收</span>
                  </button>
                )}

                {/* 实时预览按钮 */}
                <button
                  type="button"
                  onClick={handleOpenPreview}
                  className="flex items-center gap-1 px-2.5 py-1 rounded bg-blue-50 border border-blue-300 text-blue-700 hover:bg-blue-100 font-medium text-[11px] transition-colors shadow-2xs cursor-pointer"
                  title="打开看板内置 Webview 浏览器进行响应式实时验收 (P)"
                >
                  <Eye className="w-3 h-3 text-blue-600" />
                  <span>实时预览 (P)</span>
                </button>

                {/* 控制台与终端日志 */}
                <button
                  type="button"
                  onClick={() => setShowDevServerModal(true)}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-slate-50 border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium text-[11px] transition-colors shadow-2xs cursor-pointer"
                  title="查看服务运行实时输出日志与命令管理 (D)"
                >
                  <Terminal className="w-3 h-3 text-slate-600" />
                  <span>服务控制台 (D)</span>
                </button>
              </div>

              {/* 验收结项与报告操作 */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!showReportPreview) void loadDeliveryReport();
                    setShowReportPreview(v => !v);
                  }}
                  className="flex items-center gap-1 text-[11px] font-medium text-purple-700 bg-purple-50 border border-purple-200 hover:bg-purple-100 px-2.5 py-1 rounded transition-colors shadow-2xs cursor-pointer"
                >
                  <FileText className="w-3 h-3 text-purple-600" />
                  <span>{showReportPreview ? '收起报告' : '交付结项报告'}</span>
                </button>
                {(card.acceptance_results || []).some(r => !r.passed) && (
                  <button
                    type="button"
                    onClick={handleOverrideAllAndMarkDone}
                    className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 px-2.5 py-1 rounded transition-colors shadow-2xs cursor-pointer"
                    title="人工确认所有验收标准已达成并标记为 Done"
                  >
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    <span>人工放行结项</span>
                  </button>
                )}
              </div>
            </div>

            {/* 4. 新项目技术架构选型与治理 Skills 门禁 */}
            {card.tech_stack_selection && (
              <div className="text-xs bg-white/95 p-3 rounded-lg border border-slate-200/70 space-y-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                    <Layers className="w-4 h-4 text-purple-600" />
                    <span>新项目技术架构选型与治理 Skills</span>
                    {card.tech_stack_selection.status === 'approved' ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        已手动确认选型
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-300 animate-pulse">
                        <AlertCircle className="w-3 h-3 text-amber-600" />
                        首次选型待确认
                      </span>
                    )}
                  </div>
                  {card.tech_stack_selection.status !== 'approved' && (
                    <button
                      type="button"
                      onClick={handleApproveTechStack}
                      disabled={approvingTechStack}
                      className="flex items-center gap-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 rounded shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                      title="确认采纳该选型方案，并自动安装工程治理技能套件"
                    >
                      {approvingTechStack ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                      <span>确认选型并自动安装治理技能</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-200/80">
                  <div>
                    <span className="font-medium text-slate-700">推荐架构: </span>
                    <span className="font-mono text-purple-800 font-semibold">{card.tech_stack_selection.architecture}</span>
                  </div>
                  {card.tech_stack_selection.backend && (
                    <div>
                      <span className="font-medium text-slate-700">后端服务: </span>
                      <span className="font-mono text-slate-800">{card.tech_stack_selection.backend}</span>
                    </div>
                  )}
                  {card.tech_stack_selection.frontend && (
                    <div>
                      <span className="font-medium text-slate-700">前端/UI: </span>
                      <span className="font-mono text-slate-800">{card.tech_stack_selection.frontend}</span>
                    </div>
                  )}
                  {card.tech_stack_selection.database && (
                    <div>
                      <span className="font-medium text-slate-700">数据存储: </span>
                      <span className="font-mono text-slate-800">{card.tech_stack_selection.database}</span>
                    </div>
                  )}
                </div>

                {card.tech_stack_selection.rationale && (
                  <p className="text-[11px] text-slate-600 italic bg-amber-50/50 p-2 rounded border border-amber-200/60">
                    💡 <strong>选型理由与权衡说明:</strong> {card.tech_stack_selection.rationale}
                  </p>
                )}

                {card.tech_stack_selection.skills && card.tech_stack_selection.skills.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    <span className="text-[11px] text-slate-500 font-medium">搭载工程治理 Skills (Codex/Agent):</span>
                    {card.tech_stack_selection.skills.map((sk: string) => (
                      <span key={sk} className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                        ${sk}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 5. 可见与可复现用例看板 (Visible & Reproducible Test Cases) */}
            {card.test_cases && card.test_cases.length > 0 && (
              <div className="text-xs bg-white/95 p-3 rounded-lg border border-slate-200/70 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span className="font-semibold text-slate-800">
                      可见与可复现验收用例 ({card.test_cases.filter((t: any) => t.passed).length}/{card.test_cases.length} 验证通过)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowTestCases(v => !v)}
                    className="text-[11px] text-indigo-600 hover:text-indigo-800 font-medium cursor-pointer"
                  >
                    {showTestCases ? '收起用例' : '展开用例详情'}
                  </button>
                </div>

                {showTestCases && (
                  <div className="space-y-2 mt-2">
                    {card.test_cases.map((tc: any, idx: number) => {
                      const isRunning = runningTestCaseId === tc.id;
                      const hasLiveOutput = testCaseOutput?.id === tc.id;

                      return (
                        <div key={tc.id || idx} className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1.5 hover:bg-slate-50 transition-colors">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-slate-800 text-[11px] px-1.5 py-0.5 rounded bg-slate-200">
                                {tc.id || `TC-${idx + 1}`}
                              </span>
                              <span className="font-medium text-slate-900 text-xs">{tc.title}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              {tc.passed ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-300">
                                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                  PASSED 通过
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-300">
                                  <XCircle className="w-3 h-3 text-rose-600" />
                                  FAILED 未通过
                                </span>
                              )}
                              {tc.reproduce_command && (
                                <button
                                  type="button"
                                  onClick={() => handleRunTestCase(tc.id)}
                                  disabled={isRunning}
                                  className="flex items-center gap-1 text-[10px] bg-indigo-600 hover:bg-indigo-500 text-white px-2 py-0.5 rounded font-medium transition-colors shadow-2xs cursor-pointer disabled:opacity-50"
                                  title="在本地工作区立即执行该用例复现命令并检测退出码"
                                >
                                  {isRunning ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Play className="w-2.5 h-2.5 fill-white" />}
                                  <span>立即复现</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="text-[11px] text-slate-500">
                            <strong>关联验收项:</strong> {tc.criterion}
                          </div>

                          {tc.reproduce_steps && tc.reproduce_steps.length > 0 && (
                            <div className="text-[11px] text-slate-600 bg-white p-2 rounded border border-slate-200/70">
                              <div className="font-semibold text-slate-700 mb-0.5">人工复现操作步骤:</div>
                              <ol className="list-decimal list-inside space-y-0.5 text-slate-600">
                                {tc.reproduce_steps.map((step: string, si: number) => (
                                  <li key={si}>{step}</li>
                                ))}
                              </ol>
                            </div>
                          )}

                          {tc.reproduce_command && (
                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[10px] text-slate-500">
                                <span>客观复现脚本/命令:</span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyCommand(tc.reproduce_command)}
                                  className="text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 hover:underline"
                                >
                                  <Copy className="w-2.5 h-2.5" />
                                  <span>复制命令</span>
                                </button>
                              </div>
                              <pre className="bg-slate-900 text-emerald-400 p-2 rounded font-mono text-[10px] overflow-x-auto whitespace-pre-wrap break-all select-all border border-slate-800">
                                {tc.reproduce_command}
                              </pre>
                            </div>
                          )}

                          {hasLiveOutput && (
                            <div className="bg-slate-950 border border-slate-800 rounded p-2 text-[10px] font-mono text-slate-300 max-h-24 overflow-y-auto">
                              <div className="text-indigo-400 font-semibold mb-0.5">▶ 最新复现终端执行输出:</div>
                              <pre className="whitespace-pre-wrap">{testCaseOutput.output}</pre>
                            </div>
                          )}

                          <div className="flex items-center justify-between text-[10px] text-slate-400 pt-0.5">
                            <span>预期: {tc.expected_result}</span>
                            {tc.verified_at && (
                              <span>核验时间: {new Date(tc.verified_at).toLocaleTimeString()}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
          {/* 元数据 + 描述 + 清单 + 评论 (概览 & 清单 Tab) */}
          <div className={`flex flex-col gap-3 ${(detailTab === 'overview' || detailTab === 'all') ? '' : 'hidden'}`}>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">状态</label>
              <select value={status} onChange={e => setStatus(e.target.value as any)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full">
                <option value="backlog">backlog</option>
                <option value="todo">todo</option>
                <option value="in_progress">in_progress</option>
                <option value="review">review</option>
                <option value="done">done</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500">优先级（0-4）</label>
              <input
                type="number" min={0} max={4} value={priority}
                onChange={e => setPriority(Number(e.target.value))}
                className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">Sprint</label>
              <select value={sprintId} onChange={e => setSprintId(e.target.value)} className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full">
                <option value="">Backlog（无 Sprint）</option>
                {orderSprintsForSelect(sprints).map(s => (
                  <option key={s.id} value={s.id}>{sprintOptionLabel(s)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500">标签（逗号分隔）</label>
              <input
                value={tagsText} onChange={e => setTagsText(e.target.value)}
                className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between">
                <label className="text-xs text-slate-500">截止时间 (Due Date)</label>
                {dueDate && (
                  <button
                    type="button"
                    onClick={() => handleDueDateChange('')}
                    className="text-[10px] text-slate-400 hover:text-rose-600"
                    title="清空截止时间"
                  >
                    清空
                  </button>
                )}
              </div>
              <input
                type="date"
                value={dueDate ? dueDate.slice(0, 10) : ''}
                onChange={e => handleDueDateChange(e.target.value)}
                className="mt-1 px-2 py-1.5 border border-slate-300 rounded text-sm w-full"
              />
            </div>
            <div>
              <label className="text-xs text-slate-500">排期与时效预警</label>
              <div className="mt-1 h-[34px] flex items-center">
                {dueDate ? (
                  (() => {
                    const due = new Date(dueDate);
                    if (isNaN(due.getTime())) return <span className="text-xs text-slate-400">未知日期</span>;
                    const now = new Date();
                    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
                    const target = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
                    const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
                    if (diffDays < 0) {
                      return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-rose-100 text-rose-700 border border-rose-300 animate-pulse">
                          <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                          已逾期 {Math.abs(diffDays)} 天
                        </span>
                      );
                    } else if (diffDays === 0) {
                      return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300">
                          <Clock className="w-3.5 h-3.5 text-amber-600" />
                          今日截止 (注意进度)
                        </span>
                      );
                    } else if (diffDays === 1) {
                      return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-100 text-blue-700 border border-blue-200">
                          <Clock className="w-3.5 h-3.5 text-blue-600" />
                          明日截止
                        </span>
                      );
                    } else {
                      return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
                          <Calendar className="w-3.5 h-3.5 text-slate-500" />
                          剩余 {diffDays} 天
                        </span>
                      );
                    }
                  })()
                ) : (
                  <span className="text-xs text-slate-400 italic">未设置截止时间</span>
                )}
              </div>
            </div>
          </div>

          {/* 前置依赖卡片 */}
          <section className="bg-slate-50/70 border border-slate-200/80 rounded-lg p-2.5">
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                <GitFork className="w-3.5 h-3.5 text-amber-600" />
                <span>前置依赖卡片 ({dependsOn.length})</span>
              </label>
              {allCards && allCards.filter(c => c.id !== card.id && !dependsOn.includes(c.id)).length > 0 && (
                <select
                  value=""
                  onChange={async (e) => {
                    const addId = e.target.value;
                    if (!addId) return;
                    const next = [...dependsOn, addId];
                    setDependsOn(next);
                    await onSave({ depends_on: next });
                  }}
                  className="text-xs border border-slate-300 rounded px-1.5 py-0.5 bg-white text-slate-700 cursor-pointer"
                >
                  <option value="">＋ 添加前置依赖…</option>
                  {allCards
                    .filter(c => c.id !== card.id && !dependsOn.includes(c.id))
                    .map(c => (
                      <option key={c.id} value={c.id}>
                        {c.title} ({c.status})
                      </option>
                    ))}
                </select>
              )}
            </div>

            {dependsOn.length === 0 ? (
              <p className="text-[11px] text-slate-400 italic">暂无前置依赖，可直接派发执行</p>
            ) : (
              <div className="flex flex-wrap gap-1.5 mt-1">
                {dependsOn.map(depId => {
                  const depCard = allCards?.find(c => c.id === depId);
                  const isDone = depCard?.status === 'done';
                  return (
                    <span
                      key={depId}
                      className={`inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border font-medium ${
                        isDone
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      <span>{isDone ? '✓' : '⚠️'}</span>
                      <span className="max-w-[200px] truncate" title={depCard?.title || depId}>
                        {depCard?.title || depId}
                      </span>
                      <span className={`text-[10px] px-1 py-0.2 rounded font-mono ${isDone ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                        {depCard?.status || 'unknown'}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const next = dependsOn.filter(id => id !== depId);
                          setDependsOn(next);
                          await onSave({ depends_on: next });
                        }}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer ml-0.5"
                        title="移除该依赖"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </section>

          {/* 描述 + Markdown 预览 */}
          <section>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-slate-500">描述（Markdown）</label>
              <button
                onClick={() => setPreviewMode(v => !v)}
                className="text-[10px] text-slate-500 hover:text-slate-700 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100"
              >
                {previewMode ? <><Edit3 className="w-3 h-3" /> 编辑</> : <><Eye className="w-3 h-3" /> 预览</>}
              </button>
            </div>
            {previewMode ? (
              <div className="prose prose-sm max-w-none bg-slate-50 border border-slate-200 rounded p-3 min-h-[8rem] text-sm">
                {description ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{description}</ReactMarkdown>
                ) : (
                  <p className="text-slate-400 italic">（无描述）</p>
                )}
              </div>
            ) : (
              <textarea
                value={description} onChange={e => setDescription(e.target.value)}
                rows={6}
                className="px-2 py-1.5 border border-slate-300 rounded text-sm w-full font-mono"
                placeholder="支持 Markdown：标题、列表、代码块、表格…"
              />
            )}
          </section>

          {/* Checklist 子任务 */}
          <section className="bg-slate-50/70 border border-slate-200/80 rounded-lg p-3">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700">
                  开发事项清单 ({doneCount}/{items.length})
                </span>
                {items.length > 0 && (
                  <span className="text-[10px] text-slate-500 font-mono">
                    {Math.round((doneCount / items.length) * 100)}%
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {card.source && card.source !== 'local' && (
                  <label className="flex items-center gap-1.5 text-[10px] text-slate-600 cursor-pointer select-none" title="勾选待办后 1.5 秒自动同步回写到飞书任务">
                    <input
                      type="checkbox"
                      checked={autoSyncChecklist}
                      onChange={e => {
                        setAutoSyncChecklist(e.target.checked);
                        try { localStorage.setItem('board_auto_sync_feishu', String(e.target.checked)); } catch {}
                      }}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3 h-3 cursor-pointer"
                    />
                    <span>勾选自动同步飞书</span>
                    {syncingChecklist && <Loader2 className="w-3 h-3 animate-spin text-blue-500 ml-0.5" />}
                    {lastChecklistSyncedAt && !syncingChecklist && (
                      <span className="text-[9px] text-slate-400">({lastChecklistSyncedAt})</span>
                    )}
                  </label>
                )}
                {card.source && card.source !== 'local' && items.length > 0 && (
                  <button
                    type="button"
                    onClick={handleWritebackChecklist}
                    disabled={writingChecklist}
                    className="text-[10px] text-blue-600 hover:text-blue-800 flex items-center gap-1 font-medium cursor-pointer"
                    title="将拆解的开发事项全量立即回写到外部任务"
                  >
                    <Send className="w-3 h-3" />
                    <span>{writingChecklist ? '同步中…' : '立即全量同步'}</span>
                  </button>
                )}
              </div>
            </div>

            {items.length > 0 && (
              <div className="w-full bg-slate-200 rounded-full h-1.5 mb-2.5 overflow-hidden">
                <div
                  className="bg-emerald-500 h-full transition-all duration-300 rounded-full"
                  style={{ width: `${Math.round((doneCount / items.length) * 100)}%` }}
                />
              </div>
            )}
            <div className="space-y-1 mb-2">
              {items.map(it => (
                <div key={it.id} className="flex items-center gap-2 group">
                  <button
                    onClick={() => handleToggleChecklistItem(it.id, !it.done)}
                    className="flex-shrink-0 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {it.done
                      ? <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      : <Square className="w-4 h-4" />}
                  </button>
                  {editingItemId === it.id ? (
                    <input
                      autoFocus
                      value={itemDraft}
                      onChange={e => setItemDraft(e.target.value)}
                      onBlur={() => commitItemRename(it.id, it.title)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); commitItemRename(it.id, it.title); }
                        if (e.key === 'Escape') setEditingItemId(null);
                      }}
                      className="flex-1 text-sm border border-indigo-300 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    />
                  ) : (
                    <span
                      onClick={() => { setEditingItemId(it.id); setItemDraft(it.title); }}
                      className={`flex-1 text-sm cursor-text hover:bg-indigo-50/60 rounded px-0.5 -mx-0.5 transition-colors ${it.done ? 'line-through text-slate-400' : 'text-slate-700'}`}
                      title="点击重命名，Enter 或点击空白处保存"
                    >
                      {it.title}
                    </span>
                  )}
                  <button
                    onClick={() => deleteItem(it.id)}
                    className="opacity-0 group-hover:opacity-100 p-0.5 text-rose-500 hover:text-rose-700"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddItem} className="flex gap-1">
              <input
                value={newItem} onChange={e => setNewItem(e.target.value)}
                placeholder="添加子任务…"
                className="flex-1 text-sm border border-slate-300 rounded px-2 py-1"
              />
              <button type="submit" className="px-2 py-1 bg-slate-900 text-white rounded hover:bg-slate-700">
                <Plus className="w-3 h-3" />
              </button>
            </form>
          </section>

          {/* 任务讨论与飞书双向评论流 */}
          <section className="border-t border-slate-200 pt-3 mt-1">
            <CardCommentsSection boardId={board.id} card={card} />
          </section>
          </div>

          {/* Agent 执行 / 验收 / 交付区块 */}
          <section className={`border-t border-slate-200 pt-3 mt-1 ${(detailTab === 'execution' || detailTab === 'acceptance' || detailTab === 'delivery' || detailTab === 'all') ? '' : 'hidden'}`}>
            <div className={`flex items-center justify-between mb-2 ${(detailTab === 'execution' || detailTab === 'all') ? '' : 'hidden'}`}>
              <h4 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-indigo-600" />
                <span>Super-Agent 角色路由与执行节点</span>
                <span className="font-mono text-slate-400">({board.agent_type})</span>
              </h4>
              <select
                value={executor}
                onChange={e => setExecutor(e.target.value)}
                className="text-xs border border-slate-300 rounded px-1.5 py-0.5 bg-white"
                title="选择默认 Agent CLI"
              >
                {agents.map(a => (
                  <option key={a.id} value={a.id} disabled={!a.available}>
                    {a.available ? '●' : '○'} {a.name}{a.available ? '' : '（未安装）'}
                  </option>
                ))}
              </select>
            </div>

            {/* 角色标签 + 目标机器 Agent 节点 + Git 分支 + 部署命令 */}
            <div className="bg-indigo-50/40 border border-indigo-100 rounded-lg p-2.5 mb-3 space-y-2">
              <div className={`grid grid-cols-1 md:grid-cols-2 gap-2 ${(detailTab === 'execution' || detailTab === 'all') ? '' : 'hidden'}`}>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-0.5">任务角色 (Role)</label>
                  <select
                    value={agentRole}
                    onChange={async (e) => {
                      const next = e.target.value;
                      setAgentRole(next);
                      await onSave({ agent_role: (next || null) as any });
                    }}
                    className="w-full text-xs border border-slate-300 rounded px-2 py-1 bg-white"
                  >
                    <option value="">🤖 自动推断角色</option>
                    {(Object.keys(ROLE_META) as AgentRole[]).map(r => (
                      <option key={r} value={r}>
                        {ROLE_META[r].label} — {ROLE_META[r].desc}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                    分配执行节点（支持限额耗尽自动 Failover）
                  </label>
                  <select
                    value={assignedNodeId}
                    onChange={async (e) => {
                      const next = e.target.value;
                      setAssignedNodeId(next);
                      await onSave({ assigned_node_id: next === 'auto' ? null : next });
                    }}
                    className="w-full text-xs border border-slate-300 rounded px-2 py-1 bg-white"
                  >
                    <option value="auto">⚡ Auto（按任务复杂度 × 节点模型档位 × 实时可用额度自动分配）</option>
                    {agentNodes.map(n => {
                      const quotaNote = n.daily_max_runs > 0
                        ? `今日 ${n.used_runs_today}/${n.daily_max_runs}次`
                        : '不限次';
                      const modelNote = n.model_profile ? ` 🧠${n.model_profile.model}·${n.model_profile.tierLabel}` : '';
                      const statusIcon = n.status === 'disabled' ? '⏸' : n.status === 'offline' ? '⚫' : n.quota_allowed === false ? '🔴' : '🟢';
                      return (
                        <option key={n.id} value={n.id}>
                          {statusIcon} {n.name}{modelNote} [{n.roles.join('/')}] ({quotaNote})
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>

              <div className={`grid grid-cols-1 md:grid-cols-2 gap-2 ${(detailTab === 'delivery' || detailTab === 'all') ? '' : 'hidden'}`}>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-0.5">关联 Git 分支 (feat/int/main)</label>
                  <input
                    value={gitBranch}
                    onChange={e => setGitBranch(e.target.value)}
                    onBlur={() => onSave({ git_branch: gitBranch.trim() || null })}
                    placeholder="如 feat/fe-login 或 int/qa-merge"
                    className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1 bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-0.5">远程拉取/部署指令 (Deploy Command)</label>
                  <input
                    value={deployCommand}
                    onChange={e => setDeployCommand(e.target.value)}
                    onBlur={() => onSave({ deploy_command: deployCommand.trim() || null })}
                    placeholder="如 git pull origin main && npm run build"
                    className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1 bg-white"
                  />
                </div>
              </div>

              {/* Readiness gate: waiting-for-clarification panel */}
              {(card.clarify_state === 'waiting' || (Array.isArray(card.clarify_questions) && card.clarify_questions.length > 0)) && (
                <div className="mt-2.5 rounded-lg border border-amber-300 bg-amber-50 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between flex-wrap gap-1.5">
                    <span className="text-[11px] font-semibold text-amber-800 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5" />
                      等待澄清 — 开发助手判定实施上下文不足，暂不派发
                    </span>
                    <button
                      type="button"
                      onClick={() => void recheckClarify()}
                      disabled={clarifyLoading}
                      className="text-[11px] px-2 py-0.5 rounded border border-amber-400 text-amber-800 bg-white hover:bg-amber-100 disabled:opacity-50 cursor-pointer flex items-center gap-1 font-medium"
                      title="带着下方评论区的全部补充信息重新评估；充分则解除等待，下轮启动流水自动继续"
                    >
                      {clarifyLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                      重新评估上下文
                    </button>
                  </div>
                  <ul className="text-[11px] text-amber-900 leading-relaxed list-disc pl-4">
                    {(card.clarify_questions || []).map((q, i) => <li key={i}>{q}</li>)}
                  </ul>
                  <p className="text-[10px] text-amber-700/80">
                    在下方评论区回答上述问题（或粘贴接口契约/目录/约束/验收方式），然后点「重新评估上下文」；下次启动流水也会自动复核。
                  </p>
                </div>
              )}

              {String(card.agent_summary || '').includes('拆解待确认') && (
                <div className="mt-2.5 flex items-center justify-between rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-1.5">
                  <span className="text-[11px] text-teal-800 flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5" />
                    拆解待确认——检查子卡片（角色/分工/验收标准）后，确认即派发就绪任务
                  </span>
                  <button
                    type="button"
                    onClick={() => void confirmDispatchChildren()}
                    disabled={confirmingDispatch}
                    className="shrink-0 text-[11px] px-2 py-0.5 rounded border border-teal-400 text-teal-800 bg-white hover:bg-teal-100 disabled:opacity-50 cursor-pointer flex items-center gap-1 font-medium"
                  >
                    {confirmingDispatch ? <Loader2 className="w-3 h-3 animate-spin" /> : <Rocket className="w-3 h-3" />}
                    确认拆解并派发
                  </button>
                </div>
              )}

              {card.status === 'done' && (
                <div className="mt-2.5 flex items-center justify-between rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1.5">
                  <span className="text-[11px] text-orange-800">
                    已交付——若不满意可人工终审驳回（打回重派，驳回项自动注入下轮目标提示）
                  </span>
                  <button
                    type="button"
                    onClick={() => void rejectAndRedispatch()}
                    disabled={rejecting}
                    className="shrink-0 text-[11px] px-2 py-0.5 rounded border border-orange-400 text-orange-800 bg-white hover:bg-orange-100 disabled:opacity-50 cursor-pointer flex items-center gap-1 font-medium"
                  >
                    {rejecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <XCircle className="w-3 h-3" />}
                    驳回重派
                  </button>
                </div>
              )}

              {/* Deploy Matrix: per-machine deploy targets */}
              <div className={`mt-2.5 pt-2.5 border-t border-slate-100 ${(detailTab === 'delivery' || detailTab === 'all') ? '' : 'hidden'}`}>
                <div className="flex items-center justify-between flex-wrap gap-1.5 mb-1.5">
                  <label className="block text-[11px] font-medium text-slate-600">
                    部署矩阵 Deploy Targets（验收通过后在对应机器逐台拉取最新并执行）
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void saveDeployTargets([...deployTargets, { node_id: '', working_dir: '', command: '' }])}
                      className="text-[11px] px-2 py-0.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      + 添加目标机器
                    </button>
                    {deployTargets.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void runDeployMatrix()}
                        disabled={deployRunning}
                        className="text-[11px] px-2 py-0.5 rounded border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer flex items-center gap-1 font-medium"
                        title="按顺序在每台目标机器上执行部署命令，结果写入卡片评论并推送飞书"
                      >
                        {deployRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Rocket className="w-3 h-3" />}
                        执行部署矩阵
                      </button>
                    )}
                  </div>
                </div>
                {deployTargets.length === 0 ? (
                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    未配置。为每台需要部署的机器添加一行：选择节点 + 工作目录 + 命令（命令留空则回退使用上方 Deploy Command）。默认需在验收后手动点「执行部署矩阵」；设置 deploy_requires_approval=0 可改为验收后自动执行。
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {deployTargets.map((t, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <select
                          value={t.node_id || ''}
                          onChange={e => {
                            const next = deployTargets.map((tt, j) => (j === i ? { ...tt, node_id: e.target.value } : tt));
                            void saveDeployTargets(next);
                          }}
                          className="w-36 text-[11px] border border-slate-300 rounded px-1 py-1 bg-white"
                        >
                          <option value="">选择节点…</option>
                          {agentNodes.map(n => (
                            <option key={n.id} value={n.id}>
                              {n.transport === 'ssh' ? '🖧' : '💻'} {n.name}
                            </option>
                          ))}
                        </select>
                        <input
                          value={t.working_dir || ''}
                          onChange={e => setDeployTargets(prev => prev.map((tt, j) => (j === i ? { ...tt, working_dir: e.target.value } : tt)))}
                          onBlur={() => void saveDeployTargets(deployTargets)}
                          placeholder="工作目录（空=节点默认）"
                          className="flex-1 min-w-0 text-[11px] font-mono border border-slate-300 rounded px-1.5 py-1 bg-white"
                        />
                        <input
                          value={t.command || ''}
                          onChange={e => setDeployTargets(prev => prev.map((tt, j) => (j === i ? { ...tt, command: e.target.value } : tt)))}
                          onBlur={() => void saveDeployTargets(deployTargets)}
                          placeholder="部署命令（空=回退 Deploy Command）"
                          className="flex-1 min-w-0 text-[11px] font-mono border border-slate-300 rounded px-1.5 py-1 bg-white"
                        />
                        <input
                          value={t.check || ''}
                          onChange={e => setDeployTargets(prev => prev.map((tt, j) => (j === i ? { ...tt, check: e.target.value } : tt)))}
                          onBlur={() => void saveDeployTargets(deployTargets)}
                          placeholder="健康检查（可选，如 curl -fsS localhost:3000/api/health）"
                          className="flex-1 min-w-0 text-[11px] font-mono border border-slate-300 rounded px-1.5 py-1 bg-white"
                          title="部署命令成功后执行；失败则该目标判失败（防'命令绿了服务挂了'）"
                        />
                        <button
                          type="button"
                          onClick={() => void saveDeployTargets(deployTargets.filter((_, j) => j !== i))}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                          title="移除该部署目标"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* AI 拆解与验收标准 (验收 & 用例 Tab) */}
            <div className={(detailTab === 'acceptance' || detailTab === 'all') ? '' : 'hidden'}>
            <div className="mb-3 flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  onClick={handleDecompose}
                  disabled={decomposing || multiDecomposing}
                  className="text-xs px-2.5 py-1 rounded border border-teal-300 text-teal-700 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 flex items-center gap-1 cursor-pointer font-medium"
                  title="拆解当前单张卡片内部的待办清单 + 验收标准"
                >
                  {decomposing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  单卡 AI 拆解
                </button>

                <button
                  type="button"
                  onClick={() => handleMultiRoleDecompose(false)}
                  disabled={multiDecomposing || decomposing}
                  className="text-xs px-2.5 py-1 rounded border border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 flex items-center gap-1 cursor-pointer font-medium"
                  title="将母需求按【接口契约 + 前端卡 + 后端卡 + 联调验证卡 + 部署上线卡】拆分为多张 DAG 子卡片并自动分配对应的 Agent 节点"
                >
                  {multiDecomposing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Layers className="w-3 h-3" />}
                  ✨ 多角色拆卡 (FE/BE/QA/Deploy)
                </button>

                <button
                  type="button"
                  onClick={() => handleMultiRoleDecompose(true)}
                  disabled={multiDecomposing || decomposing}
                  className="text-xs px-2.5 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-1 cursor-pointer font-medium shadow-2xs"
                  title="一键拆分前后端/联调/部署子卡片，并立即并发派发前后端卡片，完成后自动唤醒联调与部署！"
                >
                  {multiDecomposing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Rocket className="w-3 h-3" />}
                  拆卡并并发启动全链路
                </button>

                {/* 验收模板库下拉 */}
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) handleApplyTemplate(e.target.value);
                  }}
                  className="text-xs border border-indigo-200 bg-indigo-50/70 text-indigo-700 rounded px-2 py-1 font-medium cursor-pointer"
                  title="选择标准化验收模板，直接套用到卡片"
                >
                  <option value="">＋ 应用验收模板…</option>
                  {ACCEPTANCE_TEMPLATES.map(t => (
                    <option key={t.id} value={t.id}>
                      [{t.category}] {t.name} ({t.criteria.length}条)
                    </option>
                  ))}
                </select>
              </div>

              {(card.acceptance?.length ?? 0) > 0 && (
                <span className="text-[11px] text-slate-500 font-medium">已配置 {card.acceptance.length} 条标准</span>
              )}
            </div>

            {decomposePlan && (
              <div className="mb-3 text-[11px] text-slate-600 bg-teal-50 border border-teal-200 rounded p-2 whitespace-pre-wrap">
                {decomposePlan}
              </div>
            )}

            <div className="mb-3">
              <div className="flex items-center justify-between mb-1.5">
                <div className="text-[11px] font-semibold text-slate-700">验收标准列表</div>
                {(card.acceptance_results || []).some(r => !r.passed) && (
                  <button
                    type="button"
                    onClick={handleOverrideAllAndMarkDone}
                    className="text-[10px] text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded px-1.5 py-0.5 flex items-center gap-1 transition-colors font-medium cursor-pointer"
                    title="强制放行所有验收标准，并将卡片置为 Done"
                  >
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    全部人工放行并完成
                  </button>
                )}
              </div>

              {(card.acceptance || []).length === 0 ? (
                <p className="text-[11px] text-slate-400 italic mb-2">未配置验收标准，可通过上方「AI 拆解」或「应用验收模板」快速生成。</p>
              ) : (
                <ul className="text-[11px] text-slate-600 space-y-1 mb-2">
                  {(card.acceptance || []).map((a, i) => {
                    const verdict = card.acceptance_results?.find(r => r.criterion === a)
                      ?? card.acceptance_results?.[i];
                    return (
                      <li key={i} className="flex items-start gap-1 p-1 rounded hover:bg-slate-100/60 transition-colors group">
                        {verdict ? (
                          verdict.passed
                            ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 mt-0.5 flex-shrink-0" />
                            : <XCircle className="w-3.5 h-3.5 text-rose-500 mt-0.5 flex-shrink-0" />
                        ) : (
                          <span className="text-slate-300 mt-0.5 flex-shrink-0">○</span>
                        )}
                        <div className="flex-1 min-w-0">
                          <span className={verdict?.passed ? 'text-slate-800' : 'text-slate-600'}>{a}</span>
                          {verdict && !verdict.passed && verdict.reason && (
                            <span className="text-rose-500 block text-[10px] mt-0.5">原因：{verdict.reason}</span>
                          )}
                          {verdict?.overridden && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-1 py-0.2 ml-1">
                              人工放行
                              <button
                                type="button"
                                onClick={() => handleOverrideCriterion(a, false)}
                                className="text-slate-400 hover:text-slate-600 underline ml-0.5 cursor-pointer"
                                title="撤销放行"
                              >
                                撤销
                              </button>
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          {verdict && !verdict.passed && (
                            <button
                              type="button"
                              onClick={() => handleOverrideCriterion(a, true)}
                              className="text-[10px] text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded px-1.5 py-0.5 flex-shrink-0 transition-colors cursor-pointer"
                              title="标记此项为人工放行"
                            >
                              人工放行
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteCriterion(a)}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                            title="删除该条验收标准"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* 手动新增单条验收标准 */}
              <div className="flex items-center gap-1.5 mt-1.5">
                <input
                  value={newCriterion}
                  onChange={e => setNewCriterion(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); handleAddCriterion(); }
                  }}
                  placeholder="自定义添加验收标准（Enter 确认）…"
                  className="flex-1 text-xs px-2 py-1 border border-slate-200 rounded outline-none focus:border-indigo-400 bg-white"
                />
                <button
                  type="button"
                  onClick={handleAddCriterion}
                  className="px-2 py-1 text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-medium cursor-pointer"
                >
                  添加
                </button>
              </div>
            </div>

            {/* 执行控制、实时日志与审批 (执行 & 审批 Tab) */}
            </div>
            <div className={(detailTab === 'execution' || detailTab === 'all') ? '' : 'hidden'}>
            {card.source && card.source !== 'local' && (
              <div className="mb-3 text-[11px] text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-2 py-1">
                导入自外部数据源{card.external_url ? <> · <a href={card.external_url} target="_blank" rel="noreferrer" className="underline">查看来源</a></> : null}
              </div>
            )}

            {/* 项目目录：派发的 Agent 在此目录内工作 */}
            <div className="mb-3">
              <div className="text-[11px] font-semibold text-slate-500 mb-1">项目目录（派发时 Agent 的工作目录）</div>
              <div className="flex gap-1">
                <input
                  value={workingDirDraft}
                  onChange={e => setWorkingDirDraft(e.target.value)}
                  onBlur={saveWorkingDir}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveWorkingDir(); } }}
                  placeholder="留空则使用 agent-projects 沙箱"
                  className="flex-1 text-[11px] font-mono border border-slate-300 rounded px-2 py-1"
                />
              </div>
            </div>

            {agentStatus === 'idle' && (
              <button
                onClick={() => dispatch(executor, workingDirDraft || null, assignedNodeId)}
                className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded hover:bg-indigo-700 flex items-center gap-1.5"
              >
                <Rocket className="w-3.5 h-3.5" /> 发送给 Agent
              </button>
            )}
            {agentStatus === 'running' && (
              <div className="text-xs text-blue-700 space-y-1">
                <div className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>执行中…</span>
                  <span className="text-slate-400">
                    {liveLogs && liveLogs.length > 0 ? `日志 ${liveLogs.length} 条 · 每 3s 刷新` : '等待首批日志…'}
                  </span>
                </div>
                {liveLogs && liveLogs.length > 0 && (
                  <LogList logs={liveLogs} autoScroll />
                )}
              </div>
            )}
            {agentStatus === 'awaiting_approval' && (
              <div className="space-y-2 animate-fadeIn">
                <ApprovalPreviewCard
                  runId={runId || card.agent_run_id || ''}
                  fallbackReason={card.run_blocked_reason}
                  theme="light"
                  showFeedbackInput
                  feedback={approvalFeedback}
                  onFeedbackChange={setApprovalFeedback}
                  onApprove={async () => {
                    const ok = await approveRun(true, approvalFeedback.trim() || undefined);
                    if (ok) {
                      setApprovalFeedback('');
                      showToast('已批准放行，Agent 正在继续执行...', 'success');
                      onRefreshBoard?.();
                    } else {
                      showToast('操作失败', 'error');
                    }
                  }}
                  onReject={async () => {
                    const ok = await approveRun(false, approvalFeedback.trim() || undefined);
                    if (ok) {
                      setApprovalFeedback('');
                      showToast('已阻断终止执行', 'info');
                      onRefreshBoard?.();
                    } else {
                      showToast('操作失败', 'error');
                    }
                  }}
                />
                {liveLogs && liveLogs.length > 0 && (
                  <details className="group text-[11px] px-1">
                    <summary className="cursor-pointer text-amber-800 font-medium select-none">
                      查看最新实时日志 ({liveLogs.length} 条)
                    </summary>
                    <div className="mt-1">
                      <LogList logs={liveLogs} autoScroll />
                    </div>
                  </details>
                )}
              </div>
            )}
            {agentStatus === 'completed' && (
              <div className="text-xs space-y-2">
                <div className="text-emerald-700 font-medium flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> 已完成
                </div>
                {agentSummary && (
                  <div className="text-slate-600 bg-slate-50 border border-slate-200 p-2 rounded whitespace-pre-wrap">
                    {agentSummary}
                  </div>
                )}
                <details ref={completedDetailsRef} onToggle={e => handleToggleLogs((e.target as HTMLDetailsElement).open)} className="group">
                  <summary className="cursor-pointer text-indigo-600 hover:text-indigo-800 select-none">
                    {logsLoading ? '加载日志…' : '查看完整日志'}
                  </summary>
                  {logs !== null && (
                    <LogList logs={logs} />
                  )}
                </details>
                <button onClick={() => dispatch(executor, workingDirDraft || null, assignedNodeId)} className="text-indigo-600 hover:underline">再次执行</button>
              </div>
            )}
            {agentStatus === 'interrupted' && (
              <div className="text-xs space-y-2">
                <div className="text-orange-700 font-medium flex items-center gap-1">
                  <PauseCircle className="w-3.5 h-3.5 text-orange-600" /> 已中断
                </div>
                {agentSummary && (
                  <div className="text-slate-600 bg-orange-50 border border-orange-200 p-2 rounded whitespace-pre-wrap">
                    {agentSummary}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => resume(executor, workingDirDraft || null, assignedNodeId)}
                    className="px-2.5 py-1 bg-orange-600 hover:bg-orange-700 text-white rounded text-xs font-medium cursor-pointer shadow-xs inline-flex items-center gap-1"
                  >
                    <span>从断点继续执行 (Resume)</span>
                  </button>
                  <button onClick={() => dispatch(executor, workingDirDraft || null, assignedNodeId)} className="text-indigo-600 hover:underline">从头重新执行</button>
                </div>
              </div>
            )}
            {agentStatus === 'failed' && (
              <div className="text-xs space-y-2">
                <div className="text-rose-700 font-medium flex items-center gap-1">
                  <XCircle className="w-3 h-3" /> 失败
                </div>
                {agentSummary && (
                  <div className="text-slate-600 bg-rose-50 border border-rose-200 p-2 rounded whitespace-pre-wrap">
                    {agentSummary}
                  </div>
                )}
                <details ref={failedDetailsRef} onToggle={e => handleToggleLogs((e.target as HTMLDetailsElement).open)} className="group">
                  <summary className="cursor-pointer text-rose-600 hover:text-rose-800 select-none">
                    {logsLoading ? '加载日志…' : '查看完整日志'}
                  </summary>
                  {logs !== null && (
                    <LogList logs={logs} tone="error" />
                  )}
                </details>
                <div className="flex items-center gap-2">
                  <button onClick={() => resume(executor, workingDirDraft || null, assignedNodeId)} className="text-orange-600 hover:underline font-medium">从断点恢复 (Resume)</button>
                  <span className="text-slate-300">|</span>
                  <button onClick={() => dispatch(executor, workingDirDraft || null, assignedNodeId)} className="text-indigo-600 hover:underline">重试</button>
                </div>
              </div>
            )}
            </div>
          </section>
        </div>

        <footer className="px-4 py-3 border-t border-slate-200 flex justify-between items-center">
          <span className={`text-[11px] flex items-center gap-1 ${
            saveState === 'error' ? 'text-rose-600' : 'text-slate-400'
          }`}>
            {saveState === 'saving' && <><Loader2 className="w-3 h-3 animate-spin" /> 保存中…</>}
            {saveState === 'saved' && <>✓ 已自动保存</>}
            {saveState === 'error' && <>保存失败，请重试</>}
            {saveState === 'idle' && <>修改会自动保存</>}
          </span>
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded">关闭</button>
        </footer>
      </div>

      {showPRModal && (
        <PullRequestModal board={board} card={card} onClose={() => setShowPRModal(false)} />
      )}
      {showBroadcastModal && (
        <LarkBroadcastModal board={board} card={card} onClose={() => setShowBroadcastModal(false)} />
      )}
      {showDevServerModal && (
        <DevServerModal
          boardId={board.id}
          workingDir={targetDir || undefined}
          onClose={() => setShowDevServerModal(false)}
          onStatusChange={st => setServerStatus(st)}
        />
      )}
      {showWebviewModal && (
        <WebviewPreviewModal
          initialUrl={serverStatus?.url || (serverStatus?.port ? `http://localhost:${serverStatus.port}` : previewUrl)}
          boardId={board.id}
          onSendToAgent={async (snippet) => {
            try {
              const r = await fetch(`/api/boards/${board.id}/cards/${card.id}/comments`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ author: '用户', content: snippet }),
              });
              if (!r.ok) throw new Error('写入评论失败');
              showToast('已将拾取元素写入卡片评论，Agent 下轮执行将自动参考', 'success');
              onRefreshBoard?.();
            } catch (e: any) {
              showToast(`写入失败: ${e?.message || e}`, 'error');
            }
          }}
          onClose={() => setShowWebviewModal(false)}
        />
      )}
      {showTerminalModal && (
        <Suspense fallback={null}>
          <CardTerminalModal
            boardId={board.id}
            cardId={card.id}
            cardTitle={card.title}
            workingDir={targetDir || undefined}
            onClose={() => setShowTerminalModal(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
