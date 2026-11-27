/**
 * Shared Agent-fleet metadata — the single place for role labels and the
 * fleet-node view type. Registration/editing lives ONLY in the global
 * AgentFleetPanel (发行中心); board-level UIs consume nodes read-only.
 */
import type { AgentNode, AgentRole } from '../../types';

export interface NodeErrorDiagnosticMeta {
  category: 'auth' | 'quota' | 'trust_permission' | 'network_ssh' | 'config_missing' | 'runtime_limit' | 'unknown';
  badge: string;
  title: string;
  hint: string;
}

export interface NodeLiveQuotaMeta {
  source: string;
  tokens: number;
  costUsd: number;
  model?: string | null;
  rateLimitPercent?: number | null;
  rateLimitWindow?: string | null;
  rateLimitResetAt?: string | null;
  syncedAt: string;
  note?: string | null;
}

export interface NodeModelProfileMeta {
  model: string;
  provider?: string | null;
  tier: 'flagship' | 'balanced' | 'fast' | 'unknown';
  tierLabel: string;
  source: string;
  detectedAt: string;
}

export interface AgentNodeWithQuota extends AgentNode {
  active_runs?: number;
  quota_allowed?: boolean;
  quota_reason?: string | null;
  quota_usage_ratio?: number;
  /** M5 分角色画像: per-role win rate & avg duration. */
  role_stats?: Record<string, { completed: number; failed: number; successRate: number; avgSeconds: number }>;
  /** Unified structured error classification & fix guidance. */
  error_diagnostic?: NodeErrorDiagnosticMeta | null;
  /** Latest real quota telemetry synced from CLI ledger or fleet DB. */
  live_quota?: NodeLiveQuotaMeta | null;
  /** Auto-detected underlying model & capability tier used for automatic routing. */
  model_profile?: NodeModelProfileMeta | null;
}

export const ROLE_META: Record<AgentRole, { label: string; color: string; desc: string }> = {
  frontend: { label: '🎨 前端开发', color: 'bg-sky-50 text-sky-700 border-sky-200', desc: 'React/UI/样式/组件交互' },
  backend: { label: '⚙️ 后端开发', color: 'bg-indigo-50 text-indigo-700 border-indigo-200', desc: 'API/数据库/核心业务逻辑' },
  qa: { label: '🧪 联调验证', color: 'bg-amber-50 text-amber-700 border-amber-200', desc: '分支合并/E2E测试/验收门禁' },
  deploy: { label: '🚀 拉取部署', color: 'bg-emerald-50 text-emerald-700 border-emerald-200', desc: 'Git拉取/构建/服务重启上线' },
  architect: { label: '📐 架构设计', color: 'bg-purple-50 text-purple-700 border-purple-200', desc: '需求拆解/接口契约/Code Review' },
  general: { label: '🤖 通用全栈', color: 'bg-slate-100 text-slate-700 border-slate-200', desc: '通用编程与自动化任务' },
};
