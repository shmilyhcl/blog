/**
 * Deterministic Agent Model Detector & Task-Model Fitness Scorer.
 *
 * Inspects each local (or cached SSH) Agent's native config/state files to
 * discover the exact model it is currently configured to use BEFORE dispatch,
 * classifies the model into a capability tier (flagship / balanced / fast),
 * and scores model-to-task fitness for automatic node routing (zero LLM calls).
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { AgentNode, Card } from '../types';
import { getSetting, setSetting } from '../db/sqlite';

export type ModelTier = 'flagship' | 'balanced' | 'fast' | 'unknown';
export type TaskComplexity = 'complex' | 'standard' | 'lightweight';

export interface AgentModelProfile {
  model: string;
  provider?: string | null;
  tier: ModelTier;
  tierLabel: string;
  source: string;
  detectedAt: string;
}

const TIER_LABELS: Record<ModelTier, string> = {
  flagship: '旗舰档',
  balanced: '均衡档',
  fast: '极速档',
  unknown: '默认档',
};

/**
 * Pure deterministic model capability tier classifier.
 */
export function classifyModelTier(modelName: string | null | undefined, executor?: string): ModelTier {
  const m = String(modelName || '').toLowerCase().trim();
  const ex = String(executor || '').toLowerCase().trim();

  if (!m) {
    if (ex === 'antigravity') return 'flagship';
    if (ex === 'claude' || ex === 'codex') return 'flagship';
    return 'unknown';
  }

  // Fast / flash / mini / lite / haiku models (high speed, low cost)
  if (/(flash|mini|lite|nano|haiku|small|turbo-lite|8b|7b|4b|3b)/i.test(m)) {
    return 'fast';
  }

  // Flagship / deep reasoning / heavy coding models
  if (/(opus|sonnet|gpt-6|gpt-5|gpt-4\.5|o3|o1|qwen3\.7-plus|qwen3-max|qwen-max|gemini-3-pro|gemini-2\.5-pro|deepseek-r1|deepseek-v4-pro|claude-4|claude-3\.7|claude-3\.5|antigravity)/i.test(m)) {
    return 'flagship';
  }

  // Balanced full-stack workhorse models
  if (/(glm-5|glm-4|qwen3|qwen2\.5|qwen-plus|deepseek-v3|deepseek-v4|deepseek-chat|gpt-4o|codex|kimi|doubao|minimax)/i.test(m)) {
    return 'balanced';
  }

  return 'balanced';
}

export function getTierLabel(tier: ModelTier): string {
  return TIER_LABELS[tier] || '默认档';
}

/**
 * Pure deterministic card complexity classifier (zero LLM calls).
 * Used to pair heavy/complex tasks with flagship models and light tasks with fast models.
 */
export function inferCardComplexity(card: Partial<Card>): TaskComplexity {
  const title = String(card.title || '');
  const desc = String(card.description || '');
  const tags = Array.isArray(card.tags) ? card.tags.join(' ') : '';
  const text = `${title} ${desc} ${tags}`.toLowerCase();
  const acceptanceCount = Array.isArray(card.acceptance) ? card.acceptance.length : 0;
  const prio = String(card.priority || '').toLowerCase();

  // Lightweight indicators (docs, small styling tweaks, copy, config, single test, deploy)
  const isLightText =
    /(文档|readme|文案|错别字|注释|样式微调|颜色|图标|改名|rename|typo|docs|lint|format|部署|拉取|重启|清理|cleanup)/i.test(text) &&
    !/(完整|系统|架构|重构|鉴权|登录|数据库|迁移|全栈|并发|支付)/i.test(text);
  if (isLightText && desc.length < 180 && acceptanceCount <= 2) {
    return 'lightweight';
  }

  // Complex indicators (architecture, full-stack, refactor, auth/security, DB migration, multi-criteria)
  const isComplexText =
    /(架构|重构|完整|系统|全栈|数据库|表结构|迁移|鉴权|登录|安全|权限|并发|分布式|容灾|网关|微服务|支付|核心|优化性能|architect|refactor|migration|full.?stack)/i.test(text);
  if (
    isComplexText ||
    card.agent_role === 'architect' ||
    acceptanceCount >= 4 ||
    desc.length >= 260 ||
    prio === 'p0' ||
    prio === 'urgent'
  ) {
    return 'complex';
  }

  return 'standard';
}

/**
 * Score how well a model tier fits a task's complexity (+0..45 pts).
 * Ensures complex tasks prefer flagship models while lightweight tasks prefer
 * fast/flash models (saving flagship quota for hard engineering work).
 */
export function scoreModelFitness(tier: ModelTier, complexity: TaskComplexity): number {
  if (complexity === 'complex') {
    if (tier === 'flagship') return 45;
    if (tier === 'balanced') return 26;
    if (tier === 'fast') return 6;
    return 18;
  }
  if (complexity === 'lightweight') {
    if (tier === 'fast') return 42;
    if (tier === 'balanced') return 30;
    if (tier === 'flagship') return 16;
    return 20;
  }
  // standard
  if (tier === 'balanced') return 36;
  if (tier === 'flagship') return 32;
  if (tier === 'fast') return 22;
  return 20;
}

function readJsonSafe(filePath: string): any | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function saveCachedNodeModel(nodeId: string, profile: AgentModelProfile): void {
  try {
    setSetting(`node_model_profile_${nodeId}`, JSON.stringify(profile));
  } catch { /* best effort */ }
}

export function getCachedNodeModel(nodeId: string): AgentModelProfile | null {
  try {
    const raw = getSetting(`node_model_profile_${nodeId}`, '');
    if (!raw) return null;
    return JSON.parse(raw) as AgentModelProfile;
  } catch {
    return null;
  }
}

/**
 * Detect the active model configured for an AgentNode from its native local config
 * (or cached SSH probe / live quota metadata). Fast, synchronous, zero network I/O.
 */
export function detectNodeModel(node: AgentNode, opts?: { homeDir?: string }): AgentModelProfile {
  const home = opts?.homeDir || os.homedir();
  const ex = (node.executor || '').toLowerCase();
  const nowIso = new Date().toISOString();

  // Check explicit `--model xxx` or `-m xxx` in command_override first
  const overrideModelMatch = node.command_override?.match(/(?:--model|-m)\s+["']?([^\s"']+)["']?/);
  if (overrideModelMatch?.[1]) {
    const model = overrideModelMatch[1];
    const tier = classifyModelTier(model, ex);
    return { model, tier, tierLabel: getTierLabel(tier), source: 'command_override', detectedAt: nowIso };
  }

  // SSH nodes rely on cached model discovered during probe / usage sync
  if (node.transport === 'ssh') {
    const cached = getCachedNodeModel(node.id);
    if (cached) return cached;
    const fallbackTier = classifyModelTier(null, ex);
    return {
      model: `${ex}-remote (待探活探测)`,
      tier: fallbackTier,
      tierLabel: getTierLabel(fallbackTier),
      source: 'ssh_default',
      detectedAt: nowIso,
    };
  }

  // 1. Claude Code (local)
  if (ex === 'claude') {
    const dirMatch = node.command_override?.match(/CLAUDE_CONFIG_DIR=([^\s]+)/);
    const claudeDir = dirMatch ? dirMatch[1].replace(/^~/, home) : path.join(home, '.claude');
    const cfg = readJsonSafe(path.join(claudeDir, 'settings.json'));
    const envModel = cfg?.env?.ANTHROPIC_MODEL || cfg?.env?.ANTHROPIC_DEFAULT_SONNET_MODEL || cfg?.env?.ANTHROPIC_DEFAULT_OPUS_MODEL;
    const rawModel = String(envModel || cfg?.model || '').trim();
    if (rawModel) {
      const tier = classifyModelTier(rawModel, ex);
      return { model: rawModel, tier, tierLabel: getTierLabel(tier), source: '~/.claude/settings.json', detectedAt: nowIso };
    }
  }

  // 2. CodeArts CLI (local)
  if (ex === 'codearts') {
    const modelState = readJsonSafe(path.join(home, '.codeartsdoer', 'state', 'model.json'));
    const first = Array.isArray(modelState?.recent) ? modelState.recent[0] : null;
    if (first?.modelID) {
      const model = String(first.modelID);
      const tier = classifyModelTier(model, ex);
      return {
        model,
        provider: first.providerID ? String(first.providerID) : null,
        tier,
        tierLabel: getTierLabel(tier),
        source: '~/.codeartsdoer/state/model.json',
        detectedAt: nowIso,
      };
    }
  }

  // 3. Codex CLI (local)
  if (ex === 'codex') {
    try {
      const tomlPath = path.join(home, '.codex', 'config.toml');
      if (fs.existsSync(tomlPath)) {
        const toml = fs.readFileSync(tomlPath, 'utf8');
        const m = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        if (m?.[1]) {
          const tier = classifyModelTier(m[1], ex);
          return { model: m[1], tier, tierLabel: getTierLabel(tier), source: '~/.codex/config.toml', detectedAt: nowIso };
        }
      }
    } catch { /* ignore */ }

    // Fallback: latest Codex session file's model field
    try {
      const sessRoot = path.join(home, '.codex', 'sessions');
      if (fs.existsSync(sessRoot)) {
        const years = fs.readdirSync(sessRoot).filter(d => /^\d{4}$/.test(d)).sort().reverse();
        outer: for (const y of years.slice(0, 2)) {
          const months = fs.readdirSync(path.join(sessRoot, y)).sort().reverse();
          for (const mo of months.slice(0, 2)) {
            const days = fs.readdirSync(path.join(sessRoot, y, mo)).sort().reverse();
            for (const day of days.slice(0, 3)) {
              const dayDir = path.join(sessRoot, y, mo, day);
              const files = fs.readdirSync(dayDir).filter(f => f.endsWith('.jsonl')).sort().reverse();
              if (files[0]) {
                const head = fs.readFileSync(path.join(dayDir, files[0]), 'utf8').slice(0, 128 * 1024);
                const m = head.match(/"model"\s*:\s*"([^"]+)"/);
                if (m?.[1]) {
                  const tier = classifyModelTier(m[1], ex);
                  return { model: m[1], tier, tierLabel: getTierLabel(tier), source: '~/.codex/sessions', detectedAt: nowIso };
                }
                break outer;
              }
            }
          }
        }
      }
    } catch { /* ignore */ }
  }

  // 4. ZCode (local)
  if (ex === 'zcode') {
    const zSet = readJsonSafe(path.join(home, '.zcode', 'v2', 'setting.json'));
    const prov = Array.isArray(zSet?.enabledBuiltinAgentCliProviders) ? zSet.enabledBuiltinAgentCliProviders[0] : zSet?.providerFamilyDomain;
    if (prov) {
      const model = prov === 'glm' || prov === 'bigmodel' ? 'glm-5 (ZCode)' : `${prov} (ZCode)`;
      const tier = classifyModelTier(model, ex);
      return { model, provider: String(prov), tier, tierLabel: getTierLabel(tier), source: '~/.zcode/v2/setting.json', detectedAt: nowIso };
    }
  }

  // 5. Antigravity CLI (local)
  if (ex === 'antigravity') {
    const tier: ModelTier = 'flagship';
    return { model: 'antigravity (Google 旗舰)', provider: 'google', tier, tierLabel: getTierLabel(tier), source: 'agy CLI', detectedAt: nowIso };
  }

  // Fallback to cached profile if any
  const cached = getCachedNodeModel(node.id);
  if (cached) return cached;

  const tier = classifyModelTier(null, ex);
  return { model: `${ex || 'default'} (默认)`, tier, tierLabel: getTierLabel(tier), source: 'default', detectedAt: nowIso };
}
