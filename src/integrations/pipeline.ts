/**
 * Card pipeline orchestration — the glue between external tasks, LLM
 * decomposition, agent dispatch and acceptance:
 *
 *   import (taskSources) → card
 *     → decomposeCard: LLM splits the card into a todo checklist + acceptance
 *       criteria (enriched with project memory and the external knowledge base)
 *     → dispatch (board.ts) → agent run
 *     → runAcceptanceGate: when the run finishes, judge the result against the
 *       acceptance criteria, settle the card and push the update back to the
 *       external source.
 */
import { Type } from '@google/genai';
import {
  getCard, updateCard, updateCardAgent, listChecklistItems, deleteChecklistItem,
  createChecklistItem, replaceChecklistAndDecompose, recordAcceptanceHistory, getLogs, createLog, getRun, listProjects,
  getSetting,
} from '../db/sqlite';
import { callUnifiedLlm, extractJsonFromLlm, selectModelForTask } from '../llm';
import { queryExternalKnowledge, formatKnowledgeBlock } from './externalKnowledge';
import { pushCardUpdateToSource } from './taskSources';
import { runVerification, getRunCommitSha, getRecentCommits } from '../projectTooling';
import { notifyFeishu } from './notify';

export interface DecomposeResult {
  todos: string[];
  acceptance: string[];
  plan: string;
  verifyCommand: string;
}

import { isSafeVerifyCommand } from '../safetyRules';
export { isSafeVerifyCommand };

/** Build project-memory context for a card (best-effort, may be empty). */
function buildMemoryContext(): string {
  try {
    const projects = listProjects().slice(0, 5);
    if (projects.length === 0) return '';
    const lines = projects.map(p =>
      `- ${p.projectName || p.workingDir.split('/').pop()}（${p.techStack || '技术栈未知'}）${p.progress ? `，最近进度：${String(p.progress).slice(0, 100)}` : ''}`
    );
    return `\n\n【本地项目背景 — 拆解时可参考既有项目情况】\n${lines.join('\n')}`;
  } catch {
    return '';
  }
}

/**
 * Split a card into a todo checklist + acceptance criteria via the review
 * model. Writes checklist items and the acceptance list onto the card and
 * moves it to 'todo'. Enrichment sources (project memory, external KB) are
 * best-effort — decomposition works without them.
 */
export async function decomposeCard(boardId: string, cardId: string): Promise<DecomposeResult> {
  const card = getCard(cardId);
  if (!card || card.board_id !== boardId) throw new Error('卡片不存在');

  // Optional external-knowledge enrichment.
  let knowledgeBlock = '';
  try {
    const kb = await queryExternalKnowledge(`${card.title}\n${card.description || ''}`.trim(), 3);
    knowledgeBlock = formatKnowledgeBlock(kb, 1500);
  } catch { /* knowledge is optional */ }

  // Optional local knowledge RAG enrichment (bridge built-in knowledge base with board)
  let localKnowledgeBlock = '';
  try {
    const { searchRag } = await import('../rag/retriever');
    const ragRes = await searchRag({
      query: `${card.title} ${card.description || ''}`.trim(),
      topK: 3,
      strategy: 'hybrid',
    });
    if (ragRes?.chunks && ragRes.chunks.length > 0) {
      localKnowledgeBlock = `\n【本地知识库参考】：\n` + ragRes.chunks
        .map((c, i) => `[参考 ${i + 1}: ${c.docTitle}]\n${c.chunk.content.slice(0, 500)}`)
        .join('\n---\n');
    }
  } catch { /* local knowledge RAG is optional */ }

  const prompt = `请把以下开发任务卡片拆解为可执行的待办清单和验收标准。

卡片标题：${card.title}
卡片描述：${card.description || '（无）'}
${knowledgeBlock ? `\n${knowledgeBlock}` : ''}${localKnowledgeBlock ? `\n${localKnowledgeBlock}` : ''}${buildMemoryContext()}

要求：
1. todos：3-8 个有序的实现步骤，每条一句话，可独立勾选完成
2. acceptance：3-6 条可客观核验的验收标准（能明确回答"做没做到"）
3. plan：一句话概括实现思路
4. verifyCommand：如果存在一条能在项目目录里客观验证产出的 shell 命令（如 npm test、npm run build、pytest），给出它；没有合适命令则为 null

只输出 JSON：{"todos": ["..."], "acceptance": ["..."], "plan": "...", "verifyCommand": "npm test 或 null"}`;

  const raw = await callUnifiedLlm({
    systemInstruction: '你是资深技术负责人，负责把任务卡片拆解为可执行、可验收的粒度。',
    prompt,
    model: selectModelForTask('review'),
    schema: {
      type: Type.OBJECT,
      properties: {
        todos: { type: Type.ARRAY, items: { type: Type.STRING } },
        acceptance: { type: Type.ARRAY, items: { type: Type.STRING } },
        plan: { type: Type.STRING },
        verifyCommand: { type: Type.STRING, nullable: true },
      },
      required: ['todos', 'acceptance', 'plan'],
    },
  });

  const parsed = extractJsonFromLlm(raw, {}, 'decomposeCard');
  const todos = Array.isArray(parsed.todos) ? parsed.todos.map(String).filter(Boolean).slice(0, 8) : [];
  const acceptance = Array.isArray(parsed.acceptance) ? parsed.acceptance.map(String).filter(Boolean).slice(0, 6) : [];
  const plan = typeof parsed.plan === 'string' ? parsed.plan : '';
  // Objective verification: keep only simple single-process commands — reject
  // anything with destructive/suspicious shapes before it ever runs.
  const verifyCommandRaw = typeof parsed.verifyCommand === 'string' ? parsed.verifyCommand.trim() : '';
  const verifyCommand = verifyCommandRaw && isSafeVerifyCommand(verifyCommandRaw) ? verifyCommandRaw : '';

  if (todos.length === 0 && acceptance.length === 0) {
    throw new Error('拆解结果为空（模型未返回有效的 todos/acceptance）');
  }

  // Atomically replace previous checklist items and update card metadata in a single transaction
  replaceChecklistAndDecompose({
    cardId,
    todos,
    acceptance,
    verifyCommand: verifyCommand || null,
    newStatus: card.status === 'backlog' ? 'todo' : undefined,
    description: plan && !card.description ? `**实现思路**：${plan}\n\n${card.description || ''}` : undefined,
  });

  const runId = (card as any)?.agent_run_id;
  if (runId) {
    try {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'agent_thought',
        message: `📋 卡片需求已拆解完成：\n- 检查项 (${todos.length} 条):\n${todos.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}\n- 验收标准 (${acceptance.length} 条):\n${acceptance.map((a, i) => `  ${i + 1}. ${a}`).join('\n')}${verifyCommand ? `\n- 客观验证命令: \`${verifyCommand}\`` : ''}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString(),
      });
    } catch { /* best effort */ }
  }

  return { todos, acceptance, plan, verifyCommand };
}

export interface AcceptanceCriterionResult {
  criterion: string;
  passed: boolean;
  reason?: string;
}

export interface AcceptanceResult {
  passed: boolean;
  failedCriteria: string[];
  /** Per-criterion verdicts — persisted on the card for board visibility. */
  results: AcceptanceCriterionResult[];
  summary: string;
}

/**
 * Judge a finished run against the card's acceptance criteria via the review
 * model. Cards without criteria pass automatically (summary-only flow).
 */
export async function judgeAcceptance(cardId: string, runId: string): Promise<AcceptanceResult> {
  const card = getCard(cardId);
  const run = getRun(runId);
  const acceptance: string[] = Array.isArray(card?.acceptance) ? card.acceptance : [];

  if (!card || !run || acceptance.length === 0) {
    // Check if verifyCommand was configured even without explicit acceptance criteria
    const verifyCommand: string | null = (card as any)?.verify_command || null;
    if (verifyCommand && run?.workingDir) {
      const vr = await runVerification(run.workingDir, [verifyCommand]);
      if (!vr.passed) {
        const failOutcome: AcceptanceResult = {
          passed: false,
          failedCriteria: [`客观验证命令 \`${verifyCommand}\` 退出码 ${vr.exitCode}（执行失败）`],
          results: [{ criterion: `客观验证: ${verifyCommand}`, passed: false, reason: vr.output.slice(0, 150) }],
          summary: `构建/测试验证失败 (exit ${vr.exitCode})`,
        };
        try {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'verification',
            message: `❌ 验收未通过 (未达标): ${failOutcome.summary}\n${failOutcome.failedCriteria[0]}`,
            isSafe: true,
            requiresApproval: false,
            isApproved: true,
            timestamp: new Date().toISOString(),
          });
        } catch {}
        return failOutcome;
      }
    }

    // No criteria — carry the run's own final output as the summary.
    const logs = run ? getLogs(runId) : [];
    const finalResult = [...logs].reverse().find(l => l.sender === 'result');
    const outcome: AcceptanceResult = {
      passed: true,
      failedCriteria: [],
      results: [],
      summary: (finalResult?.message || '执行完成（未配置验收标准）').slice(0, 200),
    };
    try {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'verification',
        message: `✅ 验收通过: ${outcome.summary}`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString(),
      });
    } catch {}
    return outcome;
  }

  const logs = getLogs(runId);
  const finalResult = [...logs].reverse().find(l => l.sender === 'result' || l.sender === 'claude_text');
  let evidence = (finalResult?.message || '').slice(0, 3000) || run.targetGoal.slice(0, 500);

  // Objective evidence first: actually run the card's verify command in the
  // run's working directory when one is configured.
  let objectiveBlock = '';
  let objectivePassed: boolean | null = null;
  let objectiveFailureReason = '';
  const verifyCommand: string | null = (card as any).verify_command || null;
  if (verifyCommand && run.workingDir) {
    const vr = await runVerification(run.workingDir, [verifyCommand]);
    objectivePassed = vr.passed;
    if (!vr.passed) {
      objectiveFailureReason = `客观验证命令 \`${verifyCommand}\` 退出码 ${vr.exitCode}（失败）: ${vr.output.slice(0, 200).trim() || '无输出'}`;
    }
    objectiveBlock = [
      `客观验证命令：\`${verifyCommand}\`（在工作目录 ${run.workingDir} 执行）`,
      `退出码：${vr.exitCode}（${vr.passed ? '通过' : '失败'}）`,
      `输出：\n${vr.output.slice(0, 1500)}`,
      vr.passed
        ? '注意：验证命令通过是客观事实，涉及"测试/构建可通过"类标准时应据此判定。'
        : '注意：验证命令失败是客观事实，涉及"测试/构建可通过"类标准必须判为未达成。',
    ].join('\n');
  } else if (verifyCommand && !run.workingDir) {
    objectiveBlock = `客观验证命令 \`${verifyCommand}\` 未执行：本次运行没有工作目录。涉及"测试/构建可通过"类标准时按未验证处理，宁可打回。`;
  }

  const raw = await callUnifiedLlm({
    systemInstruction: '你是严格的验收员。逐条核对验收标准，只有全部满足才允许通过。宁可打回也不放过未达成的条目。客观验证命令的结果优先于 Agent 的口头汇报。',
    prompt: `任务：${card.title}\n\n验收标准：\n${acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}\n\n执行产出（Agent 结果摘要）：\n${evidence}${objectiveBlock ? `\n\n=== 客观验证 ===\n${objectiveBlock}` : ''}\n\n逐条判断每条验收标准是否达成，只输出 JSON：{"results": [{"criterion": "...", "passed": true/false, "reason": "..."}], "summary": "一句话总结"}`,
    model: selectModelForTask('review'),
    schema: {
      type: Type.OBJECT,
      properties: {
        results: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              criterion: { type: Type.STRING },
              passed: { type: Type.BOOLEAN },
              reason: { type: Type.STRING },
            },
            required: ['criterion', 'passed'],
          },
        },
        summary: { type: Type.STRING },
      },
      required: ['results', 'summary'],
    },
  });

  const parsed = extractJsonFromLlm(raw, {}, 'judgeAcceptance');
  const results: AcceptanceCriterionResult[] = (Array.isArray(parsed.results) ? parsed.results : [])
    .map((r: any) => ({
      criterion: String(r?.criterion || ''),
      passed: r?.passed === true,
      ...(r?.reason ? { reason: String(r.reason).slice(0, 200) } : {}),
    }))
    .filter((r: AcceptanceCriterionResult) => r.criterion);
  const failedCriteria = results
    .filter(r => !r.passed)
    .map(r => `${r.criterion}${r.reason ? `（${r.reason.slice(0, 80)}）` : ''}`);
  let summary = typeof parsed.summary === 'string' ? parsed.summary : '';

  // Mechanical override: If objective verification command was run and failed,
  // it is an indisputable ground truth failure regardless of LLM verdict.
  if (objectivePassed === false) {
    failedCriteria.unshift(objectiveFailureReason || `客观验证命令 \`${verifyCommand}\` 执行失败`);
    results.unshift({
      criterion: `客观验证: ${verifyCommand}`,
      passed: false,
      reason: objectiveFailureReason,
    });
    summary = summary ? `[客观验证未通过] ${summary}` : `客观验证命令 \`${verifyCommand}\` 执行失败`;
  }

  // Judge failure to produce usable output → fail closed with a clear message
  // so a human reviews the card.
  let outcome: AcceptanceResult;
  if (results.length === 0) {
    outcome = { passed: false, failedCriteria: ['验收员未返回有效判定，请人工复核'], results: [], summary };
  } else {
    outcome = { passed: failedCriteria.length === 0, failedCriteria, results, summary };
  }

  // Write acceptance outcome to run logs for full auditability
  try {
    createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId,
      sender: 'verification',
      message: outcome.passed
        ? `✅ 验收通过：所有验收标准全部达成。\n总结: ${outcome.summary}`
        : `❌ 验收未通过：\n${outcome.failedCriteria.map((f, i) => `  ${i + 1}. ${f}`).join('\n')}\n总结: ${outcome.summary}`,
      isSafe: true,
      requiresApproval: false,
      isApproved: true,
      timestamp: new Date().toISOString(),
    });
  } catch {}

  return outcome;
}

/**
 * Generate a structured engineering delivery report for a card, incorporating
 * git commits, checklist status, objective command results and acceptance criteria.
 */
export async function generateDeliveryReport(cardId: string, runId?: string | null): Promise<{
  report: string;
  commitSha?: string;
  checklistSummary: string;
  acceptanceSummary: string;
}> {
  const card = getCard(cardId);
  if (!card) throw new Error('卡片不存在');

  const run = runId ? getRun(runId) : (card.agent_run_id ? getRun(card.agent_run_id) : null);
  const checklist = listChecklistItems(cardId);
  const acceptance = Array.isArray(card.acceptance) ? card.acceptance : [];
  const acceptanceResults = Array.isArray(card.acceptance_results) ? card.acceptance_results : [];

  let commitSha: string | undefined;
  if (run?.workingDir) {
    try {
      const sha = await getRunCommitSha(run.workingDir, run.id);
      if (sha) {
        commitSha = sha;
      } else {
        const recent = await getRecentCommits(run.workingDir, 1);
        if (recent.length > 0) commitSha = recent[0].sha;
      }
    } catch { /* best effort */ }
  }

  const doneCount = checklist.filter(i => i.done).length;
  const checklistLines = checklist.map((it, idx) => `${idx + 1}. [${it.done ? 'x' : ' '}] ${it.title}`);
  const passedCriteriaCount = acceptanceResults.filter(r => r.passed).length;
  const acceptanceLines = acceptance.map((a, idx) => {
    const res = acceptanceResults.find(r => r.criterion === a);
    const passed = res?.passed === true;
    const note = res?.overridden ? '（人工放行）' : (res?.reason ? `（${res.reason}）` : '');
    return `${idx + 1}. [${passed ? 'x' : ' '}] ${a}${note}`;
  });

  const report = [
    `【研发交付结项报告】${card.title}`,
    `状态：${card.status.toUpperCase()}`,
    commitSha ? `代码提交 Commit: \`${commitSha.slice(0, 10)}\`` : '',
    (card as any).verify_command ? `客观验证命令: \`${(card as any).verify_command}\`` : '',
    acceptance.length ? `验收门禁 (${passedCriteriaCount}/${acceptance.length} 达成)：\n${acceptanceLines.join('\n')}` : '',
    checklist.length ? `开发事项清单 (${doneCount}/${checklist.length} 完成)：\n${checklistLines.join('\n')}` : '',
    card.agent_summary ? `研发总结：${card.agent_summary}` : '',
  ].filter(Boolean).join('\n\n');

  return {
    report,
    commitSha,
    checklistSummary: checklistLines.join('; '),
    acceptanceSummary: acceptanceLines.join('; '),
  };
}

/**
 * Settle a dispatched card after its agent run reached a terminal state:
 * acceptance gate (when criteria exist) → card status → push back to the
 * external task source. Best-effort end to end; never throws.
 */
export async function settleDispatchedCard(cardId: string, runId: string): Promise<void> {
  try {
    const card = getCard(cardId);
    const run = getRun(runId);
    if (!card || !run) return;

    if (run.status !== 'completed') {
      updateCardAgent(cardId, {
        agent_status: 'failed',
        agent_summary: `Agent 运行未成功（${run.status}）`,
      });
      updateCard(cardId, { status: 'review' });
      await pushCardUpdateToSource({ ...card, status: 'review', agent_summary: `运行失败（${run.status}）` });
      void notifyFeishu(`卡片执行失败：${card.title}`, [
        `**卡片:** ${card.title}`,
        `**Run:** ${runId}`,
        `**状态:** ${run.status}`,
        '请在看板中查看日志并决定是否重试。',
      ], { success: false });
      return;
    }

    const verdict = await judgeAcceptance(cardId, runId);
    // Persist per-criterion verdicts so the board can show "3/5 达标" and the
    // next dispatch can inject the unmet criteria.
    updateCard(cardId, { acceptance_results: verdict.results });
    try {
      recordAcceptanceHistory({
        cardId,
        runId,
        passed: verdict.passed,
        summary: verdict.summary,
        failedCriteria: verdict.failedCriteria,
        results: verdict.results,
      });
    } catch { /* best effort */ }
    const delivery = await generateDeliveryReport(cardId, runId);

    const targetStatus = verdict.passed ? 'done' : 'review';
    try {
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId,
        sender: 'system',
        message: `🏁 卡片【${card.title}】结算完成：状态流转为 "${targetStatus}" (验收${verdict.passed ? '全部达成' : '存在未达成标准'})。`,
        isSafe: true,
        requiresApproval: false,
        isApproved: true,
        timestamp: new Date().toISOString(),
      });
    } catch {}

    if (verdict.passed) {
      updateCardAgent(cardId, {
        agent_status: 'completed',
        agent_summary: verdict.summary || '验收通过',
      });
      updateCard(cardId, { status: 'done' });
      await pushCardUpdateToSource({
        ...card,
        status: 'done',
        agent_summary: verdict.summary || '验收通过',
        commitSha: delivery.commitSha,
        checklistSummary: delivery.checklistSummary,
        acceptanceSummary: delivery.acceptanceSummary,
        report: delivery.report,
      });

      // Optional auto-PR (setting `auto_pr_on_acceptance` = '1'): push the
      // head branch and open the PR via gh so a passed card is review-ready
      // without a manual step. Best-effort — failures never break settlement.
      let autoPrLine = '';
      if (getSetting('auto_pr_on_acceptance', '') === '1' && run.workingDir) {
        try {
          const { generatePullRequestDetails, createPullRequestViaGh } = await import('../services/pullRequestService');
          const { runProjectGitCommand } = await import('../projectTooling');
          const baseBranch = getSetting('auto_pr_base_branch', 'main');
          const details = await generatePullRequestDetails(card, run.workingDir, baseBranch);
          if (details.compareUrl) {
            const push = await runProjectGitCommand(run.workingDir, `push -u origin ${details.headBranch}`);
            if (!push.success) {
              throw new Error(`分支推送失败: ${(push.stderr || push.stdout || '').trim().slice(0, 150)}`);
            }
            const creation = await createPullRequestViaGh({
              title: details.prTitle,
              body: details.prBody,
              baseBranch: details.baseBranch,
              headBranch: details.headBranch,
            }, run.workingDir);
            autoPrLine = creation.created
              ? `**PR:** ${creation.prUrl || '已创建（gh 未返回链接）'}`
              : `**PR 未创建:** ${creation.error || 'gh 返回失败'}`;
          } else {
            autoPrLine = '**PR:** 跳过（工作目录无远端仓库）';
          }
        } catch (e: any) {
          autoPrLine = `**PR:** 自动创建失败（${String(e?.message || e).slice(0, 150)}）`;
        }
        try {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'system',
            message: `🎁 自动 PR：${autoPrLine.replace(/^\*\*PR[^:]*:\*\* ?/, '')}`,
            isSafe: true, requiresApproval: false, isApproved: true,
            timestamp: new Date().toISOString(),
          });
        } catch { /* best effort */ }
      }

      void notifyFeishu(`卡片验收通过并交付：${card.title}`, [
        `**卡片:** ${card.title}`,
        `**交付总结:** ${verdict.summary || '所有验收标准均已达成并通过验证'}`,
        `**代码变动:** ${delivery.commitSha ? `Commit \`${delivery.commitSha.slice(0, 8)}\`` : '已生成本地修改'}`,
        ...(autoPrLine ? [autoPrLine] : []),
        '已在看板标记为 done。',
      ], { success: true });
    } else {
      const passCount = verdict.results.filter(r => r.passed).length;
      const failSummary = `⚠️ 验收 ${passCount}/${verdict.results.length} 条达标：${verdict.failedCriteria.join('；').slice(0, 300)}`;
      updateCardAgent(cardId, {
        agent_status: 'completed',
        agent_summary: failSummary,
      });
      updateCard(cardId, { status: 'review' });
      await pushCardUpdateToSource({
        ...card,
        status: 'review',
        agent_summary: `验收未通过：${verdict.failedCriteria.join('；')}`,
        commitSha: delivery.commitSha,
        checklistSummary: delivery.checklistSummary,
        acceptanceSummary: delivery.acceptanceSummary,
        report: delivery.report,
      });
      void notifyFeishu(`卡片验收未通过：${card.title}`, [
        `**卡片:** ${card.title}`,
        `**达标:** ${passCount}/${verdict.results.length}`,
        `**未达成:** ${verdict.failedCriteria.join('；').slice(0, 300)}`,
        '已在看板置为 review，可修复后重新派发。',
      ], { success: false });
    }
  } catch (e: any) {
    // Never let acceptance plumbing break the watcher.
    try {
      updateCardAgent(cardId, { agent_status: 'completed', agent_summary: `验收流程异常: ${String(e?.message || e).slice(0, 150)}` });
      updateCard(cardId, { status: 'review' });
    } catch { /* ignore */ }
  }
}
