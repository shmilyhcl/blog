/**
 * Unified Agent Error Diagnostics & Recovery Classifier.
 *
 * Maps raw CLI/SSH/gateway errors across all executors (Claude, Codex,
 * CodeArts, ZCode, Antigravity, Gemini, PI, SSH) into structured Chinese
 * categories with exact remediation instructions and recommended node status.
 */

export type AgentErrorCategory =
  | 'auth'
  | 'quota'
  | 'trust_permission'
  | 'network_ssh'
  | 'config_missing'
  | 'runtime_limit'
  | 'unknown';

export interface AgentErrorDiagnostic {
  category: AgentErrorCategory;
  badge: string;
  title: string;
  hint: string;
  /** Whether the node itself should be degraded on this error. */
  recommendedStatus: 'online' | 'quota_exhausted' | 'offline';
  retryable: boolean;
}

export interface NodeErrorSummary {
  category: AgentErrorCategory;
  badge: string;
  title: string;
  hint: string;
}

/**
 * Some CLIs (e.g., CodeArts) exit with code 0 even when printing an auth or
 * folder-trust failure. Detect those so runs aren't falsely marked completed.
 */
export function isSoftFailureOutput(executor: string, output: string): boolean {
  if (!output) return false;
  const ex = (executor || '').toLowerCase();
  if (ex === 'codearts') {
    return /认证失败|CODEARTS_CLI_AK|CODEARTS_CLI_SK|文件夹未被信任/i.test(output);
  }
  if (ex === 'zcode') {
    return /Invalid token|new_api_error|缺少 provider\/zcode-builtin\.json/i.test(output);
  }
  return false;
}

/**
 * Classify raw agent error / output into an actionable diagnostic.
 */
export function classifyAgentError(
  output: string,
  executor: string,
  ctx?: { workingDir?: string; host?: string | null; exitCode?: number | null }
): AgentErrorDiagnostic {
  const text = String(output || '');
  const ex = (executor || '').toLowerCase();
  const dirLabel = ctx?.workingDir || '项目工作目录';

  // 1. Folder trust / permission (per-directory — node itself remains online)
  if (/文件夹未被信任|folder.*not trusted|trust this folder/i.test(text)) {
    return {
      category: 'trust_permission',
      badge: '🛡️ 目录未信任',
      title: '工作目录尚未加入信任列表',
      hint: `请在终端执行 \`cd ${dirLabel} && ${ex === 'codearts' ? 'codearts' : ex}\` 并确认信任该目录后重试。`,
      recommendedStatus: 'online',
      retryable: false,
    };
  }

  // 2. Quota exhausted / upstream rate limit (429 / insufficient_user_quota / credit balance)
  if (
    /insufficient_user_quota|pre-consume quota|credit balance is too low|quota exceeded|usage limit|rate_limit_exceeded|rate limit reached|too many requests|\b429\b|exceeded your current quota|今日调用次数已达上限|今日 Token 额度已耗尽|今日预算额度已耗尽|今日限额已满/i.test(text)
  ) {
    let hint = '上游账号或网关额度不足 / 触发限流 (429)。建议充值、等待限流窗口重置，或在「设置」追加多 Key 负载均衡 / 切换其他在线 Agent。';
    if (ex === 'claude') {
      hint = 'Claude 账号或网关触发额度/速率限制 (429/credit low)。可等待限流窗口恢复、切换其他 Claude 节点（如 Mac-137），或在「Agent 舰队」调高/重置本节点今日限额。';
    } else if (ex === 'codex') {
      hint = 'Codex 触发 5 小时/周限额或 429 限流。建议等待限额窗口重置（可在「同步真实额度」查看剩余占比）或切至 Claude / CodeArts / Antigravity 节点。';
    } else if (ex === 'codearts') {
      hint = '华为云 CodeArts 模型额度不足或限流。请检查华为云 CodeArts 控制台配额或切至其他在线节点。';
    } else if (ex === 'zcode') {
      hint = 'ZCode 后端网关余额不足或限流，请检查网关余额或改用其他可用节点。';
    }
    return {
      category: 'quota',
      badge: '💸 额度耗尽/限流',
      title: '上游额度不足或触发限流',
      hint,
      recommendedStatus: 'quota_exhausted',
      retryable: true,
    };
  }

  // 3. Deprecated personal Gemini CLI
  if (/no longer supported for Gemini Code Assist|migrate to the Antigravity|官方已停用个人版 Gemini/i.test(text)) {
    return {
      category: 'auth',
      badge: '🚫 官方停用',
      title: '个人版 Gemini CLI 已停用',
      hint: 'Google 已停用个人版 Gemini CLI 登录，请改用本机已就绪的 Antigravity CLI (agy)。',
      recommendedStatus: 'offline',
      retryable: false,
    };
  }

  // 4. Auth / credentials / API key / token expiration
  if (
    /CODEARTS_CLI_AK|CODEARTS_CLI_SK|认证失败|Invalid token|new_api_error|Failed to refresh token|Please log out and sign in again|invalid_api_key|authentication failed|unauthorized|not logged in|\b401\b|认证令牌已过期|登录已过期/i.test(text)
  ) {
    let hint = '凭据或登录令牌失效 (401)，请重新登录后点击「探活」恢复上线。';
    if (ex === 'codearts') {
      hint = 'CodeArts 无头运行需配置华为云 AK/SK：在项目根目录 .env.local 写入 CODEARTS_CLI_AK 与 CODEARTS_CLI_SK 后重启服务并探活（申请页：https://codearts.huaweicloud.com/portal/settings/cli-auth）。';
    } else if (ex === 'codex') {
      hint = 'Codex CLI 登录令牌已过期 (401)。请在终端执行 `codex logout && codex login` 重新登录后点击「探活」上线。';
    } else if (ex === 'zcode') {
      hint = 'ZCode 网关返回 Invalid token。请运行 `zcode login` 或在 ZCode 设置更新有效 API Key 后重新探活。';
    } else if (ex === 'claude') {
      hint = 'Claude Code 认证失败 (401)。请运行 `claude auth status` 检查登录态或检查 ANTHROPIC_API_KEY / 网关配置。';
    } else if (ex === 'antigravity') {
      hint = 'Antigravity CLI (agy) 未登录或令牌失效。请运行 `agy auth login` 重新授权后点击「探活」。';
    }
    return {
      category: 'auth',
      badge: '🔑 鉴权失效',
      title: '凭据缺失或登录令牌过期',
      hint,
      recommendedStatus: 'offline',
      retryable: false,
    };
  }

  // 5. SSH / network errors
  if (
    /SSH 连接失败|permission denied \(publickey|connection refused|host key verification|timed out|unreachable|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network is unreachable|kex_exchange_identification/i.test(text)
  ) {
    let hint = '网络连接超时或目标主机不可达，请确认机器未休眠、网络互通后点击「探活」。';
    if (/permission denied/i.test(text)) {
      hint = `SSH 免密公钥未授权：请在本机运行 \`ssh-copy-id ${ctx?.host || 'user@host'}\` 后重新探活。`;
    } else if (/connection refused/i.test(text)) {
      hint = '目标机 SSH 服务未开启（macOS：系统设置 → 通用 → 共享 → 开启「远程登录」）。';
    } else if (/host key verification/i.test(text)) {
      hint = `SSH 指纹校验冲突：请在本机手动执行一次 \`ssh ${ctx?.host || 'user@host'}\` 确认指纹。`;
    }
    return {
      category: 'network_ssh',
      badge: '🌐 网络/SSH 不通',
      title: '远程节点连接失败',
      hint,
      recommendedStatus: 'offline',
      retryable: true,
    };
  }

  // 6. Missing binary / config file
  if (/ENOENT|command not found|未检测到可执行文件|未找到命令|MISSING_BIN|zcode-builtin\.json|无法启动/i.test(text)) {
    let hint = `未找到 ${executor} 可执行文件或配置，请先在「发现新 Agent」一键安装或确认 PATH 配置。`;
    if (ex === 'zcode') {
      hint = '缺少 ZCODE_BUILTIN_PROVIDER_CONFIG_FILE 环境变量，请确认 /Applications/ZCode.app 已安装完整。';
    } else if (ex === 'codearts') {
      hint = '未检测到 ~/.codeartsdoer/installers/codearts，请先完成 CodeArts CLI 安装。';
    }
    return {
      category: 'config_missing',
      badge: '⚙️ 缺少配置/程序',
      title: 'CLI 程序或配置文件缺失',
      hint,
      recommendedStatus: 'offline',
      retryable: false,
    };
  }

  // 7. Runtime cap / timeout (node itself is still healthy)
  if (/MAX execution time|MAX chat execution limit|MAX token consumption cap|执行超时|timed out/i.test(text)) {
    return {
      category: 'runtime_limit',
      badge: '⏱️ 触及单次上限',
      title: '任务触及单次时间/轮次/Token 上限',
      hint: '节点本身健康。建议将复杂任务拆分为更小卡片，或在卡片设置中适当提高超时/轮次上限后重试。',
      recommendedStatus: 'online',
      retryable: true,
    };
  }

  return {
    category: 'unknown',
    badge: '⚠️ 执行异常',
    title: ctx?.exitCode != null ? `进程异常退出 (exit ${ctx.exitCode})` : '节点最近一次运行或探活异常',
    hint: text.trim().slice(-240) || '请查看任务日志排查具体原因，或点击「探活」复测节点连通性。',
    recommendedStatus: 'online',
    retryable: true,
  };
}

/**
 * Lightweight classifier for a node's stored `last_error` string, returned on
 * `GET /api/agent-nodes` so UI cards render structured badges + fix steps.
 */
export function diagnoseNodeLastError(
  lastError: string | null | undefined,
  executor: string,
  host?: string | null
): NodeErrorSummary | null {
  if (!lastError || !lastError.trim()) return null;
  const d = classifyAgentError(lastError, executor, { host });
  return {
    category: d.category,
    badge: d.badge,
    title: d.title,
    hint: d.hint,
  };
}
