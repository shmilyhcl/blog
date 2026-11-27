/**
 * Distributed Agent Fleet Service (Super-Agent Node Registry, Quota Gate,
 * Capability Router, Connectivity Probe & SSH / Multi-Instance Executor)
 */
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  listAgentNodes,
  getAgentNode,
  updateAgentNode,
  recordAgentNodeUsage,
  getNodeRoleStats,
  getBoard,
  getRun,
  updateRun,
  createLog,
  getCard,
  recordAgentNodeRoleStats,
  addFleetEvent,
} from '../db/sqlite';
import type { AgentNode, AgentRole, Card } from '../types';
import { findDangerousMarkers } from '../safetyRules';
import { trackRunOutcome } from '../agent/metrics';
import { getExecutorDefaultArgs, resolveExecutorBinary } from '../integrations/agentExecutors';
import { classifyAgentError, isSoftFailureOutput } from './agentDiagnostics';
import {
  detectNodeModel,
  inferCardComplexity,
  scoreModelFitness,
  classifyModelTier,
  getTierLabel,
  saveCachedNodeModel,
  type AgentModelProfile,
} from './agentModelDetector';

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: string;
  usageRatio: number; // 0.0 to 1.0+
}

/**
 * Evaluate whether an AgentNode has remaining daily quota and is enabled.
 */
export function checkNodeQuota(node: AgentNode): QuotaCheckResult {
  // Compute real numeric usage ratio first so offline/disabled nodes don't render fake "100% quota full" bars.
  const ratios: number[] = [0];
  if (node.daily_max_runs > 0) ratios.push(node.used_runs_today / node.daily_max_runs);
  if (node.daily_max_tokens > 0) ratios.push(node.used_tokens_today / node.daily_max_tokens);
  if (node.daily_max_cost_usd > 0) ratios.push(node.used_cost_usd_today / node.daily_max_cost_usd);
  const actualRatio = Math.min(1, Math.max(...ratios));

  if (node.status === 'disabled') {
    return { allowed: false, reason: `节点「${node.name}」已禁用`, usageRatio: actualRatio };
  }
  if (node.status === 'offline') {
    return { allowed: false, reason: `节点「${node.name}」当前离线`, usageRatio: actualRatio };
  }

  if (node.daily_max_runs > 0 && node.used_runs_today >= node.daily_max_runs) {
    return {
      allowed: false,
      reason: `节点「${node.name}」今日调用次数已达上限 (${node.used_runs_today}/${node.daily_max_runs} 次)`,
      usageRatio: node.used_runs_today / node.daily_max_runs,
    };
  }

  if (node.daily_max_tokens > 0 && node.used_tokens_today >= node.daily_max_tokens) {
    return {
      allowed: false,
      reason: `节点「${node.name}」今日 Token 额度已耗尽 (${node.used_tokens_today}/${node.daily_max_tokens})`,
      usageRatio: node.used_tokens_today / node.daily_max_tokens,
    };
  }

  if (node.daily_max_cost_usd > 0 && node.used_cost_usd_today >= node.daily_max_cost_usd) {
    return {
      allowed: false,
      reason: `节点「${node.name}」今日预算额度已耗尽 ($${node.used_cost_usd_today.toFixed(2)}/$${node.daily_max_cost_usd.toFixed(2)})`,
      usageRatio: node.used_cost_usd_today / node.daily_max_cost_usd,
    };
  }

  return {
    allowed: true,
    usageRatio: actualRatio,
  };
}

export interface NodeSelectionOutcome {
  node: AgentNode;
  failoverFrom?: string;
  reason: string;
  modelProfile?: AgentModelProfile;
}

/**
 * Infer required role from card's explicit `agent_role`, tags, or title.
 */
export function inferCardRole(card: Partial<Card>): AgentRole {
  if (card.agent_role && ['frontend', 'backend', 'qa', 'deploy', 'architect', 'general'].includes(card.agent_role)) {
    return card.agent_role as AgentRole;
  }
  const text = `${card.title || ''} ${(card.tags || []).join(' ')} ${card.description || ''}`.toLowerCase();
  if (/部署|上线|发布|deploy|docker|k8s|pm2|拉取最新/.test(text)) return 'deploy';
  if (/联调|验证|测试|验收|qa|e2e|test|integration/.test(text)) return 'qa';
  if (/前端|页面|组件|样式|ui|ux|react|vue|tailwind|frontend|fe\b/.test(text)) return 'frontend';
  if (/后端|接口|数据库|表结构|api|sql|server|backend|be\b/.test(text)) return 'backend';
  if (/架构|设计|拆解|重构|architect|design/.test(text)) return 'architect';
  return 'general';
}

/**
 * Smart Router: Pick the best AgentNode for a card considering:
 * 1. Explicit node preference (if quota & status allow; otherwise automatic failover!)
 * 2. Role specialization match (`frontend`, `backend`, `qa`, `deploy`, `architect`, `general`)
 * 3. Per-node active concurrency slots
 * 4. Remaining daily quota headroom
 * 5. Per-role historical success rate & speed (node_role_stats — 分角色画像),
 *    falling back to the global rate when the role has no history yet.
 */
export interface PreflightCheckResult {
  ok: boolean;
  reason?: string;
}

/**
 * Deterministic pre-flight check before dispatching a card to a node:
 * catches environment-specific traps (e.g., CodeArts untrusted workingDir or
 * missing AK/SK, ZCode missing provider config) BEFORE wasting a run.
 */
export function preflightCheckNodeForWorkDir(
  node: AgentNode,
  workingDir?: string | null,
  opts?: { codeartsSettingsPath?: string }
): PreflightCheckResult {
  if (node.transport !== 'local') return { ok: true };
  const ex = (node.executor || '').toLowerCase();

  if (ex === 'codearts') {
    const cmdOverride = node.command_override || '';
    const hasAk = Boolean(process.env.CODEARTS_CLI_AK || /CODEARTS_CLI_AK=/.test(cmdOverride));
    const hasSk = Boolean(process.env.CODEARTS_CLI_SK || /CODEARTS_CLI_SK=/.test(cmdOverride));
    if (!hasAk || !hasSk) {
      return {
        ok: false,
        reason: `节点「${node.name}」缺少环境变量 CODEARTS_CLI_AK/SK，无法无头执行`,
      };
    }
    if (workingDir) {
      const settingsPath = opts?.codeartsSettingsPath || path.join(os.homedir(), '.codeartsdoer', 'cli-data', 'settings.json');
      try {
        if (fs.existsSync(settingsPath)) {
          const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
          const trusted: string[] = Array.isArray(parsed?.security?.trustedFolders)
            ? parsed.security.trustedFolders
            : Array.isArray(parsed?.trustedFolders)
              ? parsed.trustedFolders
              : [];
          const resolvedDir = path.resolve(workingDir);
          const isTrusted = trusted.some((t) => {
            if (typeof t !== 'string' || !t.trim()) return false;
            const norm = path.resolve(t.trim());
            return resolvedDir === norm || resolvedDir.startsWith(norm + path.sep);
          });
          if (!isTrusted) {
            return {
              ok: false,
              reason: `CodeArts 尚未信任目录 ${resolvedDir}（请先在该目录运行一次 codearts 确认信任）`,
            };
          }
        }
      } catch { /* ignore unreadable settings */ }
    }
  }

  if (ex === 'zcode') {
    const cfgPath = process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || '/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json';
    const hasOverride = /ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=/.test(node.command_override || '');
    if (!hasOverride && !fs.existsSync(cfgPath)) {
      return {
        ok: false,
        reason: `节点「${node.name}」缺少 ZCode 内置 provider 配置 (${cfgPath})`,
      };
    }
  }

  return { ok: true };
}

export function selectBestNodeForCard(
  card: Partial<Card>,
  preferredNodeId?: string | null,
  activeCountByNode: Map<string, number> = new Map(),
  options?: { excludeNodeIds?: string[]; workingDir?: string | null }
): NodeSelectionOutcome {
  const allNodes = listAgentNodes();
  if (allNodes.length === 0) {
    throw new Error('当前未注册任何可用的 Agent 节点，请前往全局「Agent 发行中心」注册发行节点。');
  }

  const requiredRole = inferCardRole(card);
  const board = card.board_id ? getBoard(card.board_id) : undefined;
  const effectiveWorkingDir = options?.workingDir || board?.working_dir || null;
  const enabledNodeIds: string[] = Array.isArray(board?.enabled_node_ids) ? board.enabled_node_ids : [];
  const roleBindings: Record<string, string> =
    board?.role_node_bindings && typeof board.role_node_bindings === 'object'
      ? board.role_node_bindings
      : {};

  // Filter candidate pool to project-enabled nodes (if project configured a specific subset)
  const nodes = enabledNodeIds.length > 0
    ? allNodes.filter(n => enabledNodeIds.includes(n.id))
    : allNodes;
  const candidatePool = nodes.length > 0 ? nodes : allNodes;

  // Priority: 1. Explicit call preferredNodeId -> 2. Card assigned_node_id -> 3. Project role_node_bindings[role]
  const boardRoleBoundId = roleBindings[requiredRole] && roleBindings[requiredRole] !== 'auto'
    ? roleBindings[requiredRole]
    : null;

  const targetNodeId = (preferredNodeId && preferredNodeId !== 'auto')
    ? preferredNodeId
    : (card.assigned_node_id && card.assigned_node_id !== 'auto'
      ? card.assigned_node_id
      : boardRoleBoundId);

  let failoverFrom: string | undefined;
  let failoverReason = '';

  if (targetNodeId) {
    const explicitNode = allNodes.find(n => n.id === targetNodeId);
    if (explicitNode) {
      const q = checkNodeQuota(explicitNode);
      const pf = q.allowed ? preflightCheckNodeForWorkDir(explicitNode, effectiveWorkingDir) : { ok: false, reason: q.reason };
      if (q.allowed && pf.ok) {
        const modelProfile = detectNodeModel(explicitNode);
        return {
          node: explicitNode,
          modelProfile,
          reason: boardRoleBoundId === targetNodeId && !preferredNodeId && !card.assigned_node_id
            ? `使用项目「${requiredRole}」角色绑定节点「${explicitNode.name}」[${modelProfile.model} · ${modelProfile.tierLabel}]`
            : `使用指定节点「${explicitNode.name}」[${modelProfile.model} · ${modelProfile.tierLabel}]`,
        };
      }
      // Explicit node is exhausted/offline/failed preflight -> trigger automatic failover!
      failoverFrom = explicitNode.name;
      failoverReason = pf.reason || q.reason || '节点不可用';
    }
  }

  // Score all eligible nodes in the project's candidate pool
  const complexity = inferCardComplexity(card);
  const candidates: Array<{ node: AgentNode; score: number; quotaRatio: number; modelProfile: AgentModelProfile }> = [];
  const exhaustedReasons: string[] = [];
  const excluded = new Set(options?.excludeNodeIds || []);

  for (const node of candidatePool) {
    if (excluded.has(node.id)) continue; // E8: never retry on the node that just failed
    const q = checkNodeQuota(node);
    if (!q.allowed) {
      if (q.reason) exhaustedReasons.push(q.reason);
      continue;
    }
    const pf = preflightCheckNodeForWorkDir(node, effectiveWorkingDir);
    if (!pf.ok) {
      if (pf.reason) exhaustedReasons.push(pf.reason);
      continue;
    }

    const modelProfile = detectNodeModel(node);

    let score = 0;
    // 1. Role capability match (+100 for exact role match, +30 for general)
    if (node.roles.includes(requiredRole)) {
      score += 100;
    } else if (node.roles.includes('general')) {
      score += 30;
    }

    // 2. Model-to-Task complexity fitness (+6..45 pts):
    //    complex tasks prefer flagship models; lightweight tasks prefer fast/flash models.
    score += scoreModelFitness(modelProfile.tier, complexity);

    // 3. Concurrency availability (+50 if free slot immediately available)
    const activeOnNode = activeCountByNode.get(node.id) || 0;
    if (activeOnNode < node.max_concurrency) {
      score += 50 - Math.min(20, activeOnNode * 10);
    } else {
      score -= (activeOnNode - node.max_concurrency + 1) * 15;
    }

    // 4. Quota headroom (+0..30 pts for nodes with more remaining daily quota)
    score += Math.round((1 - q.usageRatio) * 30);

    // 5. Per-role historical performance (+0..30 pts): success rate & speed for
    //    THIS role from node_role_stats; global rate as fallback when the role
    //    has no history (M5 分角色画像).
    const roleStats = getNodeRoleStats(node.id)[requiredRole];
    const totalRuns = (node.total_completed || 0) + (node.total_failed || 0);
    if (roleStats && roleStats.completed + roleStats.failed > 0) {
      const rate = roleStats.successRate;
      const speedBonus = roleStats.avgSeconds > 0 ? Math.max(0, 1 - roleStats.avgSeconds / 3600) * 10 : 5;
      score += Math.round(rate * 20 + speedBonus);
    } else {
      const successRate = totalRuns > 0 ? (node.total_completed || 0) / totalRuns : 0.8;
      score += Math.round(successRate * 20);
    }

    candidates.push({ node, score, quotaRatio: q.usageRatio, modelProfile });
  }

  if (candidates.length === 0) {
    throw new Error(
      `所有可用 Agent 节点今日额度已满或离线，无法派发任务。\n详情：${exhaustedReasons.join('；') || '无可用节点'}`
    );
  }

  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0].node;
  const chosenModel = candidates[0].modelProfile;

  const roleLabels: Record<AgentRole, string> = {
    frontend: '前端开发',
    backend: '后端开发',
    qa: '联调测试',
    deploy: '构建部署',
    architect: '架构设计',
    general: '通用研发',
  };
  const complexityLabels = {
    complex: '复杂研发',
    standard: '常规研发',
    lightweight: '轻量任务',
  };

  const baseReason = failoverFrom
    ? `原节点「${failoverFrom}」不可用（${failoverReason}），已自动故障转移至「${chosen.name}」[${chosenModel.model} · ${chosenModel.tierLabel}]`
    : `按【${complexityLabels[complexity]} + ${roleLabels[requiredRole]}】结合模型「${chosenModel.model} (${chosenModel.tierLabel})」与实时可用额度自动匹配至「${chosen.name}」`;

  return {
    node: chosen,
    failoverFrom,
    modelProfile: chosenModel,
    reason: baseReason,
  };
}

export interface NodeProbeResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  binaryPath?: string;
}

function getDefaultBinaryForExecutor(executor: string, commandOverride?: string | null): string {
  if (commandOverride && commandOverride.trim()) {
    // Strip leading env assignments like FOO=bar
    const tokens = commandOverride.trim().split(/\s+/).filter(t => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
    if (tokens[0]) return tokens[0];
  }
  return resolveExecutorBinary(executor || 'claude');
}

/**
 * Probe connectivity and CLI binary readiness for a local or remote SSH AgentNode.
 */
export function probeAgentNode(nodeId: string): NodeProbeResult {
  const node = getAgentNode(nodeId);
  if (!node) {
    return { ok: false, latencyMs: 0, message: '节点不存在' };
  }

  const start = Date.now();
  const binary = getDefaultBinaryForExecutor(node.executor, node.command_override);

  try {
    if (node.transport === 'ssh') {
      if (!node.host) {
        updateAgentNode(node.id, { status: 'offline', last_error: '未配置 SSH 主机地址 (host)' });
        return { ok: false, latencyMs: 0, message: '未配置 SSH 主机地址 (host)' };
      }
      const sshArgs = [
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=5',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-p', String(node.ssh_port || 22),
      ];
      if (node.ssh_options?.trim()) {
        sshArgs.push(...node.ssh_options.trim().split(/\s+/));
      }
      const remoteProbeCmd = [
        `command -v ${JSON.stringify(binary)} 2>/dev/null || echo "MISSING_BIN"`,
        `echo "---MODEL---"`,
        `grep -E '"ANTHROPIC_MODEL"|"ANTHROPIC_DEFAULT_SONNET_MODEL"|"model"' ~/.claude/settings.json 2>/dev/null | head -n 4 || true`,
      ].join('; ');
      sshArgs.push(node.host, remoteProbeCmd);
      const out = execSync(`ssh ${sshArgs.map(a => JSON.stringify(a)).join(' ')}`, {
        encoding: 'utf8',
        timeout: 7000,
        stdio: 'pipe',
      }).trim();
      const latencyMs = Date.now() - start;
      const [binPart, modelPart = ''] = out.split('---MODEL---');
      const binLine = (binPart || '').trim().split('\n')[0] || '';
      if (binLine.includes('MISSING_BIN') || !binLine) {
        const msg = `SSH 连通成功 (${latencyMs}ms)，但远端未找到命令: ${binary} —— 可到「发现新 Agent」区扫描后远程安装`;
        updateAgentNode(node.id, {
          last_heartbeat_at: new Date().toISOString(),
          last_error: msg,
        });
        return { ok: false, latencyMs, message: msg };
      }
      // Extract & cache remote model from ~/.claude/settings.json in the same probe round-trip
      let detectedRemoteModel: string | null = null;
      const am = modelPart.match(/"ANTHROPIC_MODEL"\s*:\s*"([^"]+)"/)
        || modelPart.match(/"ANTHROPIC_DEFAULT_SONNET_MODEL"\s*:\s*"([^"]+)"/)
        || modelPart.match(/"model"\s*:\s*"([^"]+)"/);
      if (am?.[1]) {
        detectedRemoteModel = am[1];
        const tier = classifyModelTier(detectedRemoteModel, node.executor);
        saveCachedNodeModel(node.id, {
          model: detectedRemoteModel,
          tier,
          tierLabel: getTierLabel(tier),
          source: `SSH ${node.host}:~/.claude/settings.json`,
          detectedAt: new Date().toISOString(),
        });
      }
      // Evaluate numeric quota assuming the node is back online (unless explicitly disabled)
      const q = checkNodeQuota({ ...node, status: node.status === 'disabled' ? 'disabled' : 'online' });
      const nextStatus = node.status === 'disabled' ? 'disabled' : (q.allowed ? 'online' : 'quota_exhausted');
      updateAgentNode(node.id, {
        status: nextStatus,
        last_heartbeat_at: new Date().toISOString(),
        last_error: null,
      });
      return {
        ok: true,
        latencyMs,
        binaryPath: binLine,
        message: `远程 SSH 节点在线 (${latencyMs}ms) · ${binLine}${detectedRemoteModel ? ` · 模型 ${detectedRemoteModel}` : ''}`,
      };
    } else {
      // Local transport
      const out = execSync(`which ${JSON.stringify(binary)}`, {
        encoding: 'utf8',
        timeout: 3000,
        stdio: 'pipe',
      }).trim();
      const latencyMs = Date.now() - start;
      // CodeArts CLI headless `codearts run` requires Huawei Cloud AK/SK env vars
      if (node.executor === 'codearts' && (!process.env.CODEARTS_CLI_AK || !process.env.CODEARTS_CLI_SK)) {
        const msg = `已检测到 CodeArts CLI (${out})，但无头运行需要配置环境变量 CODEARTS_CLI_AK 和 CODEARTS_CLI_SK（可写入 .env.local 后重启），并提前在工作目录运行一次 codearts 信任目录`;
        updateAgentNode(node.id, {
          status: node.status === 'disabled' ? 'disabled' : 'offline',
          last_heartbeat_at: new Date().toISOString(),
          last_error: msg,
        });
        return { ok: false, latencyMs, binaryPath: out, message: msg };
      }
      const q = checkNodeQuota({ ...node, status: node.status === 'disabled' ? 'disabled' : 'online' });
      const nextStatus = node.status === 'disabled' ? 'disabled' : (q.allowed ? 'online' : 'quota_exhausted');
      updateAgentNode(node.id, {
        status: nextStatus,
        last_heartbeat_at: new Date().toISOString(),
        last_error: null,
      });
      return {
        ok: true,
        latencyMs,
        binaryPath: out,
        message: `本机节点就绪 (${latencyMs}ms) · ${out}`,
      };
    }
  } catch (err: any) {
    const latencyMs = Date.now() - start;
    const raw = String(err?.message || err);
    // Actionable hints per failure class — a probe failure should tell you
    // what to do next, not just that it failed.
    let hint = '';
    if (/permission denied/i.test(raw)) hint = '（公钥未授权？本机跑 ssh-copy-id user@host）';
    else if (/connection refused/i.test(raw)) hint = '（目标机 SSH 服务未开启：Mac 系统设置→通用→共享→远程登录）';
    else if (/host key verification/i.test(raw)) hint = '（known_hosts 指纹冲突：手动 ssh 该机器一次并确认）';
    else if (/timed out|unreachable/i.test(raw)) hint = '（网络不通或防火墙拦截）';
    const msg = node.transport === 'ssh'
      ? `SSH 连接失败: ${raw.slice(0, 120)}${hint}`
      : `本机未检测到可执行文件 "${binary}" —— 可到「发现新 Agent」区一键安装${hint}`;
    // Keep local default nodes online for simulated fallback, but record the probe note
    updateAgentNode(node.id, {
      last_heartbeat_at: new Date().toISOString(),
      last_error: msg,
      ...(node.transport === 'ssh' ? { status: 'offline' } : {}),
    });
    return { ok: false, latencyMs, message: msg };
  }
}

/**
 * Build the shell command to run on a node (local custom command or remote SSH).
 */
export function buildNodeExecutionCommand(
  node: AgentNode,
  workingDir?: string,
  extraOps?: { gitBranch?: string | null; deployCommand?: string | null }
): { command: string; argv: string[]; env: NodeJS.ProcessEnv; description: string } {
  // One-shot flags come from the unified executor registry (built-ins, custom
  // executors, discovery catalog + per-executor setting overrides).
  const cliCmd = node.command_override?.trim()
    ? node.command_override.trim()
    : `${node.executor} ${getExecutorDefaultArgs(node.executor)}`.trim();

  const targetDir = (node.transport === 'ssh' && node.remote_working_dir)
    ? node.remote_working_dir
    : (workingDir || process.cwd());

  if (node.transport === 'ssh') {
    if (!node.host) throw new Error(`SSH 节点「${node.name}」未配置 host`);
    const argv: string[] = [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-p', String(node.ssh_port || 22),
    ];
    if (node.ssh_options?.trim()) {
      argv.push(...node.ssh_options.trim().split(/\s+/));
    }
    const remoteSteps: string[] = [
      `mkdir -p ${JSON.stringify(targetDir)}`,
      `cd ${JSON.stringify(targetDir)}`,
    ];
    if (extraOps?.gitBranch) {
      // Branch = cross-machine context handoff ("分支即上下文"): the previous
      // node may have committed & pushed to this branch, so fast-forward to
      // the remote tip first and only fall back to a fresh branch when the
      // remote ref does not exist yet. Without the origin start-point the
      // next machine would silently miss the previous machine's commits.
      remoteSteps.push(
        `(git rev-parse --is-inside-work-tree >/dev/null 2>&1 && (git fetch origin --quiet 2>/dev/null || true)` +
        ` && (git checkout -B ${JSON.stringify(extraOps.gitBranch)} ${JSON.stringify(`origin/${extraOps.gitBranch}`)} 2>/dev/null` +
        ` || git checkout -B ${JSON.stringify(extraOps.gitBranch)} 2>/dev/null || true))`
      );
    }
    if (extraOps?.deployCommand) {
      remoteSteps.push(`(${extraOps.deployCommand})`);
    }
    remoteSteps.push(cliCmd);
    const remoteScript = remoteSteps.join(' && ');
    argv.push(node.host, remoteScript);

    return {
      command: 'ssh',
      argv,
      env: { ...process.env, FORCE_COLOR: '0', CI: '1' },
      description: `ssh ${node.host}:${targetDir} -> ${cliCmd}`,
    };
  }

  // Local execution with optional command_override (which may include ENV=val prefixes)
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0', CI: '1' };
  const tokens = cliCmd.split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) {
    const token = tokens.shift()!;
    const eqIdx = token.indexOf('=');
    env[token.slice(0, eqIdx)] = token.slice(eqIdx + 1);
  }
  const binary = tokens[0] || node.executor || 'claude';
  const argv = tokens.slice(1);

  return {
    command: binary,
    argv,
    env,
    description: `${binary} ${argv.join(' ')} (cwd: ${targetDir})`,
  };
}

/**
 * Run a task directly on an SSH node or a custom-command local node,
 * streaming logs to the run and updating the node's daily quota upon completion.
 */
export async function runAgentNodeStep(
  runId: string,
  nodeId: string,
  extraOps?: { gitBranch?: string | null; deployCommand?: string | null }
): Promise<void> {
  const run = getRun(runId);
  const node = getAgentNode(nodeId);
  if (!run || run.status !== 'running' || !node) return;

  const runStartedAt = Date.now();
  // M5 分角色画像: resolve the card's role from run.card_id (set by dispatch).
  const cardRow = (run as any).card_id ? getCard((run as any).card_id) : undefined;
  const cardRole = String((cardRow as any)?.agent_role || 'general');
  const recordRoleStats = (success: boolean) => {
    try {
      recordAgentNodeRoleStats(node.id, cardRole, success, (Date.now() - runStartedAt) / 1000, (run as any).currentTokens || 0);
    } catch { /* stats are best-effort */ }
  };

  const log = (sender: string, message: string, extra?: any) => createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId,
    sender,
    message,
    isSafe: true,
    requiresApproval: false,
    isApproved: true,
    timestamp: new Date().toISOString(),
    ...extra,
  });

  let builtCmd;
  try {
    builtCmd = buildNodeExecutionCommand(node, run.workingDir, extraOps);
  } catch (err: any) {
    log('error', `节点命令构建失败: ${err?.message || err}`);
    updateRun({ id: runId, status: 'failed' });
    recordAgentNodeUsage(node.id, { runs: 1, success: false });
    recordRoleStats(false);
    return;
  }

  log(
    'system',
    `🌐 Super-Agent 节点启动: 「${node.name}」 [${node.transport.toUpperCase()}]\n执行命令: ${builtCmd.description}${extraOps?.gitBranch ? `\nGit 分支: ${extraOps.gitBranch}` : ''}${extraOps?.deployCommand ? `\n前置部署指令: ${extraOps.deployCommand}` : ''}`
  );
  log('agent_to_claude', `📤 发送任务至节点「${node.name}」:\n${run.targetGoal}`);

  updateRun({ id: runId, currentChats: 1 });

  const passPromptAsArg =
    node.transport === 'local' && (
      ((builtCmd.command === 'agy' || node.executor === 'zcode') && builtCmd.argv[builtCmd.argv.length - 1] === '-p') ||
      (node.executor === 'codearts' && builtCmd.argv[0] === 'run')
    );
  const spawnArgv = passPromptAsArg ? [...builtCmd.argv, run.targetGoal] : builtCmd.argv;

  const result = await new Promise<{ exitCode: number | null; output: string; timedOut: boolean }>((resolve) => {
    let child;
    try {
      child = spawn(builtCmd.command, spawnArgv, {
        cwd: node.transport === 'local' ? (run.workingDir || process.cwd()) : process.cwd(),
        env: builtCmd.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e: any) {
      resolve({ exitCode: -1, output: `启动失败: ${e?.message || e}`, timedOut: false });
      return;
    }

    let timedOut = false;
    let settled = false;
    const timeoutSec = Math.max(run.maxTime || 120, 15);
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000).unref?.();
    }, timeoutSec * 1000);
    timer.unref?.();

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });

    const settle = (exitCode: number | null, customOutput?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const tail = customOutput !== undefined
        ? customOutput
        : (stdout + (stderr ? `\n[stderr]\n${stderr}` : '')).trim();
      resolve({ exitCode, output: tail.slice(-16_000), timedOut });
    };

    child.on('error', (err: Error) => {
      const msg = (!stdout && !stderr)
        ? `无法执行 ${builtCmd.command}: ${err.message}`
        : (stdout + (stderr ? `\n[stderr]\n${stderr}` : '')).trim();
      settle(-1, msg);
    });
    child.on('exit', (code) => settle(code));

    if (!passPromptAsArg) {
      child.stdin.write(run.targetGoal);
    }
    child.stdin.end();
  });

  const estimatedTokens = Math.max(100, Math.round((run.targetGoal.length + result.output.length) / 4));
  const estimatedCostUsd = Number((estimatedTokens * 0.000003).toFixed(4));
  const isSoftFailure = isSoftFailureOutput(node.executor, result.output);

  if (result.exitCode === 0 && !result.timedOut && !isSoftFailure) {
    log('claude_text', `📥 节点「${node.name}」输出:\n${result.output.slice(0, 8000) || '(无输出)'}`);
    const dangerHits = findDangerousMarkers(result.output);
    if (dangerHits.length > 0) {
      log('error', `🚨 节点「${node.name}」输出中发现危险操作标记（${dangerHits.slice(0, 3).join('、')}），已拦截等待复核。`, { isSafe: false });
      updateRun({ id: runId, status: 'failed' });
      recordAgentNodeUsage(node.id, { runs: 1, tokens: estimatedTokens, costUsd: estimatedCostUsd, success: false });
      recordRoleStats(false);
      trackRunOutcome(false);
      return;
    }
    log('result', result.output.slice(0, 400) || `节点「${node.name}」执行完成`);
    updateRun({ id: runId, status: 'completed', currentTokens: estimatedTokens });
    recordAgentNodeUsage(node.id, { runs: 1, tokens: estimatedTokens, costUsd: estimatedCostUsd, success: true });
    updateAgentNode(node.id, { last_error: null });
    recordRoleStats(true);
    trackRunOutcome(true);
  } else {
    const diag = classifyAgentError(
      result.timedOut ? `执行超时（限制 ${run.maxTime}s）` : result.output,
      node.executor,
      { workingDir: run.workingDir, host: node.host, exitCode: result.exitCode }
    );
    const reason = result.timedOut
      ? `节点「${node.name}」执行超时（限制 ${run.maxTime}s）`
      : isSoftFailure
        ? `节点「${node.name}」${diag.title}`
        : `节点「${node.name}」退出码 ${result.exitCode ?? '信号终止'}`;
    log('claude_text', `📥 节点「${node.name}」输出:\n${result.output.slice(0, 4000) || '(无输出)'}`, { isSafe: false });
    log('error', `${reason}\n${result.output.slice(-1500)}`);
    log('system', `💡 故障诊断 [${diag.badge}]：${diag.hint}`);
    updateRun({ id: runId, status: 'failed', currentTokens: estimatedTokens });
    recordAgentNodeUsage(node.id, { runs: 1, tokens: estimatedTokens, costUsd: estimatedCostUsd, success: false });
    const errText = `${diag.badge} ${diag.title}：${diag.hint}`;
    if (diag.recommendedStatus === 'offline' || diag.recommendedStatus === 'quota_exhausted') {
      updateAgentNode(node.id, { status: diag.recommendedStatus, last_error: errText });
      try {
        addFleetEvent(
          diag.recommendedStatus === 'quota_exhausted' ? 'quota_exhausted' : 'node_offline',
          `${diag.badge}：${node.name}`,
          diag.hint,
          undefined,
          (run as any).card_id || undefined,
          node.id
        );
      } catch { /* best effort */ }
    } else {
      updateAgentNode(node.id, { last_error: errText });
    }
    recordRoleStats(false);
    trackRunOutcome(false);
  }
}
