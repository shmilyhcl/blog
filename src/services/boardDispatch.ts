/**
 * Board dispatch helpers — target goal assembly and agent log summarization.
 *
 * Context assembly discipline (docs/context-memory-design.md, Manus lessons):
 *  - stable segments first (role + global/user memory), variable segments last
 *    (last round's unmet criteria) — KV-cache friendly;
 *  - every segment has a char budget; overflow is handed to `onSpill` (the
 *    caller persists it onto the card comment feed) and the prompt keeps a
 *    truncation marker (Inline & Spill 个人版);
 *  - workers maintain task-context.md ON the card branch (hard protocol) —
 *    the next dispatch of the same card reads it back as L1 task memory.
 */

const ROLE_INSTRUCTIONS: Record<string, string> = {
  frontend: '【当前角色：前端研发 Agent】请专注于 UI 组件、页面交互、状态管理及接口对接，严格遵循接口契约，避免无关修改后端核心逻辑。',
  backend: '【当前角色：后端研发 Agent】请专注于服务端 API、数据模型、业务逻辑及单元测试，严格按接口契约输出字段与状态码。',
  qa: '【当前角色：联调与测试验证 Agent】请拉取并合并上游前后端分支代码，解决潜在接口或合并冲突，运行构建与端到端/集成验证命令，确保全链路联调通过。',
  deploy: '【当前角色：构建与部署 Agent】请在目标机器拉取最新已验收分支代码，执行构建、服务重启与健康检查，确保线上/测试环境平稳更新。',
  architect: '【当前角色：架构师 Agent】请负责系统架构设计、接口契约定义与疑难技术攻坚。',
};

/** Segment budgets (chars) — overflow goes to onSpill, never silently lost. */
const BUDGET = {
  memoryBlock: 2800,
  description: 4096,
  checklist: 2048,
  taskContext: 2048,
  acceptance: 4096,
};

/**
 * Trim one prompt segment to budget at a line boundary; overflow is handed
 * to onSpill (persisted on the card feed) instead of being silently lost.
 */
function budgetSection(
  label: string,
  text: string,
  maxChars: number,
  onSpill?: (label: string, content: string) => void
): string {
  const clean = (text || '').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const head = clean.slice(0, maxChars);
  const cut = head.lastIndexOf('\n');
  const kept = cut > maxChars * 0.6 ? head.slice(0, cut) : head;
  try { onSpill?.(label, clean); } catch { /* best effort */ }
  return `${kept}\n[...${label}超出预算已截断，完整内容已外置到卡片评论]`;
}

/**
 * Head + tail trimming for L1 task-context.md: keeps initial requirements/decisions
 * AND the latest round memories, folding stale middle rounds instead of dropping the tail.
 */
function budgetTaskContext(
  text: string,
  maxChars: number,
  onSpill?: (label: string, content: string) => void
): string {
  const clean = (text || '').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const headBudget = Math.floor(maxChars * 0.42);
  const tailBudget = Math.floor(maxChars * 0.52);
  const head = clean.slice(0, headBudget);
  const tail = clean.slice(clean.length - tailBudget);
  try { onSpill?.('任务记忆', clean); } catch { /* best effort */ }
  return `${head}\n\n[...中间早期轮次记忆已折叠，完整内容已外置到卡片评论...]\n\n${tail}`;
}

export function buildTargetGoal(card: {
  title: string;
  description: string | null;
  acceptance?: string[] | null;
  acceptance_results?: Array<{ criterion: string; passed: boolean; reason?: string }> | null;
  checklist?: Array<{ title: string; done?: number | boolean }> | null;
  agent_role?: string | null;
  git_branch?: string | null;
  deploy_command?: string | null;
  verify_command?: string | null;
  upstream_branches?: Array<{ title: string; branch: string }> | null;
  /** Result of the deterministic integration merge done before dispatch. */
  integration_note?: string | null;
  /** Pre-formatted L3+L2 memory block (user rules + project ledgers + SOP index). */
  memory_block?: string | null;
  /** L1 task memory read back from the card branch (task-context.md). */
  task_context?: string | null;
}, onSpill?: (label: string, content: string) => void): string {
  const parts: string[] = [card.title];

  if (card.agent_role && ROLE_INSTRUCTIONS[card.agent_role]) {
    parts.push(ROLE_INSTRUCTIONS[card.agent_role]);
  }

  // Stable memory segments first: user iron rules + project ledgers + SOP index.
  const memoryBlock = budgetSection('记忆块', card.memory_block || '', BUDGET.memoryBlock, onSpill);
  if (memoryBlock) {
    parts.push(memoryBlock);
  }

  if (card.description) {
    parts.push(budgetSection('需求描述', card.description, BUDGET.description, onSpill));
  }

  // Decomposed todo list — only expand pending items so completed ones don't bloat prompt tokens.
  const allTodos = (card.checklist || []).filter(i => Boolean(i?.title));
  if (allTodos.length > 0) {
    const pendingTodos = allTodos.filter(i => !i.done).map(i => i.title);
    const doneCount = allTodos.length - pendingTodos.length;
    const lines: string[] = ['【待办清单】'];
    if (doneCount > 0) {
      lines.push(`（已完成 ${doneCount}/${allTodos.length} 项，以下仅列待办项）`);
    }
    if (pendingTodos.length > 0) {
      lines.push(...pendingTodos.map((t, i) => `${i + 1}. ${t}`));
    } else {
      lines.push('全部待办已勾选完成，请重点核验与收尾。');
    }
    parts.push(budgetSection(
      '待办清单',
      lines.join('\n'),
      BUDGET.checklist,
      onSpill
    ));
  }

  // Git branch & multi-agent integration instructions
  const gitLines: string[] = [];
  if (card.git_branch) {
    gitLines.push(`- 当前工作分支：\`${card.git_branch}\``);
    // Hard cross-machine handoff protocol: the same card/branch may continue
    // on another node (quota failover) or feed a downstream QA merge, so
    // leaving uncommitted work behind silently breaks the chain.
    gitLines.push(`- 完成定义（硬性协议）：结束前必须依次执行 git add -A → git commit（提交信息包含本卡片标题）→ git push origin ${card.git_branch}。后续机器与下游联调都依赖该分支的远端最新提交，禁止把改动留在工作区不提交；无法推送时在输出中明确说明原因。`);
    // L1 task memory protocol: the branch carries the card's working memory.
    gitLines.push(`- 任务记忆协议：在本分支维护 \`task-context.md\`（不存在则创建），固定四节：需求要点 / 关键决定（含原因）/ 遗留问题 / 验证方式；结束前把本轮进展追加为"轮次记忆"一节，随代码一并 commit + push——下一台接手的机器靠它恢复前情。`);
  }
  if (Array.isArray(card.upstream_branches) && card.upstream_branches.length > 0) {
    gitLines.push(`- 需联调合并的上游分支：\n${card.upstream_branches.map(u => `  * ${u.title}: \`${u.branch}\``).join('\n')}`);
  }
  if (card.deploy_command) {
    gitLines.push(`- 目标部署/同步指令：\`${card.deploy_command}\``);
  }
  if (card.verify_command) {
    gitLines.push(`- 客观验证命令：\`${card.verify_command}\``);
  }
  if (gitLines.length > 0) {
    parts.push(`【代码分支与协同执行规范】\n${gitLines.join('\n')}`);
  }

  // L1 task memory read back from the branch (resume / failover continuation).
  const taskContext = budgetTaskContext(card.task_context || '', BUDGET.taskContext, onSpill);
  if (taskContext) {
    parts.push(`【任务记忆 · 分支 task-context.md 摘要（前情，勿重复已完成项）】\n${taskContext}`);
  }

  // Deterministic pre-merge result from the integration orchestrator — the
  // agent starts on a cleanly merged tree and must not re-merge by itself.
  if (card.integration_note) {
    parts.push(`【联调合并状态（系统已用 git 自动完成，请勿重复合并）】\n${card.integration_note}\n请直接在当前合并后的代码上运行构建与集成验证；若仍有冲突遗留文件，先解决冲突再验证。`);
  }

  // Acceptance criteria — the delivery gate will judge against these.
  if (Array.isArray(card.acceptance) && card.acceptance.length > 0) {
    parts.push(budgetSection(
      '验收标准',
      `【验收标准 — 完成前逐条自查】\n${card.acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}`,
      BUDGET.acceptance,
      onSpill
    ));
  }

  // Unmet criteria from the previous acceptance round — the retry must fix
  // these specifically instead of rerunning blind. (Most variable → last.)
  const failed = (card.acceptance_results || []).filter(r => r && r.passed === false);
  if (failed.length > 0) {
    parts.push(`【上一轮验收未通过 — 本轮必须优先修复】\n${failed.map(r => `- ${r.criterion}${r.reason ? `（${r.reason}）` : ''}`).join('\n')}`);
  }

  return parts.join('\n\n');
}

export interface CompressTargetGoalResult {
  goal: string;
  compressed: boolean;
  originalChars: number;
  finalChars: number;
  reason?: string;
}

/**
 * Layer-2 pre-dispatch context compression: only invokes a lightweight summary
 * model when the assembled prompt exceeds `thresholdChars` (default 7500),
 * keeping small/cold-start prompts untouched with zero extra LLM overhead.
 */
export async function compressTargetGoalIfNeeded(
  targetGoal: string,
  opts: {
    thresholdChars?: number;
    maxOutputChars?: number;
    llmFn?: (prompt: string) => Promise<string>;
  } = {},
): Promise<CompressTargetGoalResult> {
  const originalChars = targetGoal.length;
  const threshold = opts.thresholdChars ?? 7500;
  const maxOutputChars = opts.maxOutputChars ?? 2800;

  if (threshold <= 0 || originalChars <= threshold) {
    return {
      goal: targetGoal,
      compressed: false,
      originalChars,
      finalChars: originalChars,
      reason: threshold <= 0 ? 'disabled' : 'below_threshold',
    };
  }

  const compressionPrompt = [
    '你是研发任务上下文压缩助手。请将下面较长的 Agent 派发指令压缩成一份高密度交接摘要（严格控制在 2400 字符以内，中文 Markdown）：',
    '必须原样保留（不可丢失或改写）：',
    '1. 卡片核心标题、角色指令（【当前角色…】）',
    '2. Git 分支名、客观验证命令（verify_command）、部署命令（deploy_command）及 commit+push 协议',
    '3. 所有未完成待办、上一轮验收未通过/驳回原因',
    '4. 知识库与记忆块中的关键技术约束/接口契约/文件路径',
    '可大幅合并压缩的内容：冗长背景描述、已完成历史过程、重复性措辞。',
    '直接输出压缩后的指令正文，不要寒暄或解释。',
    '',
    '--- 待压缩上下文 ---',
    targetGoal.slice(0, 24000),
  ].join('\n');

  try {
    let summaryText = '';
    if (opts.llmFn) {
      summaryText = await opts.llmFn(compressionPrompt);
    } else {
      const { callUnifiedLlm, selectModelForTask } = await import('../llm');
      const model = selectModelForTask('research');
      summaryText = await Promise.race([
        callUnifiedLlm({ prompt: compressionPrompt, schema: null, model }),
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error('上下文压缩超时')), 18000)),
      ]);
    }
    const trimmed = String(summaryText || '').trim();
    if (!trimmed || trimmed.length >= originalChars * 0.85) {
      return {
        goal: targetGoal,
        compressed: false,
        originalChars,
        finalChars: originalChars,
        reason: 'no_meaningful_reduction',
      };
    }
    const finalGoal = trimmed.length > maxOutputChars
      ? `${trimmed.slice(0, maxOutputChars)}\n[...摘要已收紧至 ${maxOutputChars} 字符]`
      : trimmed;
    return {
      goal: finalGoal,
      compressed: true,
      originalChars,
      finalChars: finalGoal.length,
    };
  } catch (e: any) {
    return {
      goal: targetGoal,
      compressed: false,
      originalChars,
      finalChars: originalChars,
      reason: e?.message || 'compression_failed',
    };
  }
}

export function extractSummary(logs: Array<{ sender?: string; message?: string }>): string {
  const results = logs.filter(l => l.sender === 'result' && l.message);
  const last = results[results.length - 1];
  if (!last || !last.message) return '';
  return last.message.slice(0, 200);
}

export function extractErrorMessage(logs: Array<{ sender?: string; message?: string }>): string {
  const errs = logs.filter(l => (l.sender === 'error' || l.sender === 'system') && l.message);
  const last = errs[errs.length - 1];
  if (!last || !last.message) return 'Agent failed without error message';
  return last.message.slice(0, 200);
}
