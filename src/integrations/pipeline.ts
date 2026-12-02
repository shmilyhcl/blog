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
import fs from 'fs';
import path from 'path';
import {
  getCard, updateCard, updateCardAgent, listChecklistItems, deleteChecklistItem,
  createChecklistItem, updateChecklistItem, replaceChecklistAndDecompose, recordAcceptanceHistory, getLogs, createLog, getRun, listProjects,
  getSetting, createCard, listCards, checkCardDependencies, listAgentNodes,
  getBoard, addCardComment, createKnowledgeDoc, getCardFailedRunCount, recordAgentNodeRoleStats, addFleetEvent,
} from '../db/sqlite';
import type { AgentRole, Card } from '../types';
import { selectBestNodeForCard } from '../services/agentFleetService';
import { boardDispatchQueue } from '../services/boardDispatchQueue';
import { classifyAgentError } from '../services/agentDiagnostics';
import { runLiveDevServerSmokeCheck, isWebOrApiServiceDir, type LiveSmokeCheckResult } from '../services/devServerService';
import { callUnifiedLlm, extractJsonFromLlm, selectModelForTask } from '../llm';
import { queryExternalKnowledge, formatKnowledgeBlock } from './externalKnowledge';
import { pushCardUpdateToSource, pushChecklistToSource } from './taskSources';
import { runVerification, getRunCommitSha, getRecentCommits, runProjectGitCommand } from '../projectTooling';
import { notifyFeishu } from './notify';

export interface DecomposeResult {
  todos: string[];
  acceptance: string[];
  plan: string;
  verifyCommand: string;
}

import { isSafeVerifyCommand } from '../safetyRules';
import * as contextMemory from '../services/contextMemory';
export { isSafeVerifyCommand };

/** Build project-memory context for a card (best-effort, may be empty). */
function buildMemoryContext(boardId?: string): string {
  try {
    // L3+L2 memory injection (user rules, decision/lesson ledgers, SOP index)
    // — the freshest context wins; decompose is where scope decisions happen.
    if (boardId) {
      try {
        const board = getBoard(boardId);
        const workingDir = board?.working_dir;
        if (workingDir) {
          const cm = contextMemory;
          const proj = cm.readProjectMemory(workingDir);
          const block = cm.formatMemoryInjection({
            user: cm.getUserMemory(),
            decisions: proj.decisions,
            lessons: proj.lessons,
            skillsIndex: proj.skillsIndex,
          });
          if (block) return `\n\n${block}`;
        }
      } catch { /* memory layer optional */ }
    }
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
${knowledgeBlock ? `\n${knowledgeBlock}` : ''}${localKnowledgeBlock ? `\n${localKnowledgeBlock}` : ''}${buildMemoryContext(boardId)}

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

export interface MemoryNotes {
  /** 轮次记忆：本轮做了什么 + 关键结果（≤200 字）。 */
  roundSummary: string;
  /** 踩坑/教训（含错误尝试——保留 wrong turns 是原则）。 */
  lessons: string[];
  /** 确定的决策（进了 DECISIONS 账本，定了的不问第二遍）。 */
  decisions: string[];
  /** M-C5: 可复用 SOP（hermes 式经验习得，成功时才提炼）。 */
  skill?: { title: string; appliesWhen?: string; steps: string[] };
}

export interface AcceptanceResult {
  passed: boolean;
  failedCriteria: string[];
  /** Per-criterion verdicts — persisted on the card for board visibility. */
  results: AcceptanceCriterionResult[];
  summary: string;
  /** Same-call memory extraction products (recap pattern). */
  memoryNotes?: MemoryNotes;
}

/**
 * Judge a finished run against the card's acceptance criteria via the review
 * model. Cards without criteria pass automatically (summary-only flow).
 */
export async function judgeAcceptance(
  cardId: string,
  runId: string,
  smokeCheck?: LiveSmokeCheckResult | null
): Promise<AcceptanceResult> {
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

  const smokeFailed = Boolean(smokeCheck && !smokeCheck.skipped && !smokeCheck.passed);
  if (smokeCheck && !smokeCheck.skipped) {
    const smokeLines = [
      `真机重启与 HTTP 冒烟校验：${smokeCheck.passed ? '✅ 通过' : '❌ 失败'}`,
      smokeCheck.url ? `访问地址：${smokeCheck.url}` : '',
      `结果：${smokeCheck.summary}`,
      smokeCheck.errorDetail ? `错误详情：${smokeCheck.errorDetail}` : '',
    ].filter(Boolean).join('\n');
    objectiveBlock = objectiveBlock ? `${objectiveBlock}\n\n${smokeLines}` : smokeLines;
  }

  const raw = await callUnifiedLlm({
    systemInstruction: '你是严格的验收员。逐条核对验收标准，只有全部满足才允许通过。宁可打回也不放过未达成的条目。客观验证命令的结果优先于 Agent 的口头汇报。同时你是记忆提炼员：负责沉淀轮次记忆与项目账本条目。',
    prompt: `任务：${card.title}\n\n验收标准：\n${acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}\n\n执行产出（Agent 结果摘要）：\n${evidence}${objectiveBlock ? `\n\n=== 客观验证 ===\n${objectiveBlock}` : ''}\n\n① 逐条判断每条验收标准是否达成；② 作为记忆提炼（供后续轮次与项目账本沉淀，失败轮次也要提炼——保留错误尝试才有价值）：memory_notes = {"round_summary": "本轮做了什么+关键结果（≤200字）", "lessons": ["踩坑/教训 0-2 条，含错误尝试"], "decisions": ["确定的决策 0-1 条（没有则空数组）"], "skill": {"title": "若本次流程可复用给出 SOP 标题，否则 null", "applies_when": "适用场景", "steps": ["步骤…"]}}。\n只输出 JSON：{"results": [{"criterion": "...", "passed": true/false, "reason": "..."}], "summary": "一句话总结", "memory_notes": {...}}`,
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
        memory_notes: {
          type: Type.OBJECT,
          properties: {
            round_summary: { type: Type.STRING },
            lessons: { type: Type.ARRAY, items: { type: Type.STRING } },
            decisions: { type: Type.ARRAY, items: { type: Type.STRING } },
            skill: {
              type: Type.OBJECT,
              nullable: true,
              properties: {
                title: { type: Type.STRING },
                applies_when: { type: Type.STRING },
                steps: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
            },
          },
        },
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

  // Mechanical override: If objective verification command or live dev-server smoke check failed,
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
  if (smokeFailed && smokeCheck) {
    const smokeReason = smokeCheck.errorDetail || smokeCheck.summary;
    failedCriteria.unshift(`真机启动与 HTTP 冒烟校验失败：${smokeReason}`);
    results.unshift({
      criterion: '真机启动与 HTTP 冒烟校验',
      passed: false,
      reason: smokeReason.slice(0, 200),
    });
    summary = summary ? `[真机冒烟未通过] ${summary}` : smokeCheck.summary;
  }

  // Judge failure to produce usable output → fail closed with a clear message
  // so a human reviews the card.
  let outcome: AcceptanceResult;
  if (results.length === 0) {
    outcome = { passed: false, failedCriteria: ['验收员未返回有效判定，请人工复核'], results: [], summary };
  } else {
    outcome = { passed: failedCriteria.length === 0, failedCriteria, results, summary };
  }

  // Same-call memory extraction (recap pattern): round memory + ledger items
  // + optional SOP. Best-effort — a missing/invalid memory_notes never
  // affects the verdict itself.
  try {
    const mn = (parsed as any).memory_notes;
    if (mn && typeof mn === 'object') {
      outcome.memoryNotes = {
        roundSummary: String(mn.round_summary || '').slice(0, 300),
        lessons: Array.isArray(mn.lessons) ? mn.lessons.map(String).filter(Boolean).slice(0, 2) : [],
        decisions: Array.isArray(mn.decisions) ? mn.decisions.map(String).filter(Boolean).slice(0, 1) : [],
        ...(mn.skill && mn.skill.title && Array.isArray(mn.skill.steps) && mn.skill.steps.length > 0
          ? {
              skill: {
                title: String(mn.skill.title).slice(0, 80),
                ...(mn.skill.applies_when ? { appliesWhen: String(mn.skill.applies_when).slice(0, 200) } : {}),
                steps: mn.skill.steps.map(String).filter(Boolean).slice(0, 8),
              },
            }
          : {}),
      };
    }
  } catch { /* best effort */ }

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

  const workingDir = run?.workingDir || (card as any).run_working_dir || (card as any).execution_target?.cwd || null;

  let commitSha: string | undefined;
  if (workingDir) {
    try {
      const sha = run?.id ? await getRunCommitSha(workingDir, run.id) : null;
      if (sha) {
        commitSha = sha;
      } else {
        const recent = await getRecentCommits(workingDir, 1);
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

  const testCases: any[] = Array.isArray((card as any).test_cases) ? (card as any).test_cases : [];
  const passedTestCasesCount = testCases.filter(t => t.passed).length;
  const testCaseBlocks = testCases.map((tc, idx) => {
    const lines = [
      `▶ **用例 ${tc.id || `TC-${idx + 1}`}**: ${tc.title} [${tc.passed ? '✅ PASSED' : '❌ FAILED'}]`,
      `  • 关联验收项: ${tc.criterion}`,
      tc.preconditions ? `  • 前置条件: ${tc.preconditions}` : null,
      `  • 人工复现步骤: ${Array.isArray(tc.reproduce_steps) ? tc.reproduce_steps.join(' → ') : tc.reproduce_steps}`,
      tc.reproduce_command ? `  • 一键复现指令: \`${tc.reproduce_command}\`` : null,
      `  • 预期结果: ${tc.expected_result}`,
      tc.actual_result ? `  • 实际运行结果: ${tc.actual_result}` : null,
    ].filter(Boolean);
    return lines.join('\n');
  });

  const techStack = (card as any).tech_stack_selection;
  const techStackLine = techStack
    ? `🎯 **技术架构选型与治理 Skills**: ${techStack.architecture} (${techStack.status === 'approved' ? '✅ 人工已确认' : '⏳ 待确认'}) | 搭载 Skills: ${(techStack.skills || []).join(', ') || '标准套件'}`
    : '';

  const report = [
    `【研发交付结项报告】${card.title}`,
    `状态：${card.status.toUpperCase()}`,
    techStackLine,
    workingDir ? `📁 工程绝对路径: \`${workingDir}\`` : '',
    card.git_branch ? `🌿 关联 Git 分支: \`${card.git_branch}\`` : '🌿 Git 分支: ⚠️ 未关联分支（代码保存在本地工程目录，可随时关联分支并推送远端）',
    commitSha ? `代码提交 Commit: \`${commitSha.slice(0, 10)}\`` : '',
    `🌐 本地访问/预览: 可在看板按「D」启动本地服务控制台，按「P」打开实时预览`,
    (card as any).verify_command ? `客观验证命令: \`${(card as any).verify_command}\`` : '',
    acceptance.length ? `验收门禁 (${passedCriteriaCount}/${acceptance.length} 达成)：\n${acceptanceLines.join('\n')}` : '',
    testCases.length ? `📋 可见与可复现用例 (${passedTestCasesCount}/${testCases.length} 验证通过)：\n\n${testCaseBlocks.join('\n\n')}` : '',
    checklist.length ? `开发事项清单 (${doneCount}/${checklist.length} 完成)：\n${checklistLines.join('\n')}` : '',
    card.agent_summary ? `研发总结：${card.agent_summary}` : '',
    `👤 人工验收指引：请复核上述工程目录与运行效果，可点击用例旁的「复制命令」或「一键复现」进行客观核验，确认无误后可在看板卡片执行「人工放行结项」或一键回写外部任务。`,
  ].filter(Boolean).join('\n\n');

  return {
    report,
    commitSha,
    checklistSummary: checklistLines.join('; '),
    acceptanceSummary: acceptanceLines.join('; '),
  };
}

/**
 * Cross-machine handoff guarantee ("分支即上下文"): a completed run must
 * never leave uncommitted changes behind — the acceptance judge reads the
 * working tree, and any downstream machine (QA merge, deploy target, or a
 * failover node) continues from the branch, not from this machine's tree.
 * Best-effort: failures are logged to the run but never break settlement.
 */
/**
 * P1 仓库边界校验：只有当 workingDir 自身就是独立 Git 仓库（或独立 git worktree）根路径时，
 * 才允许执行结算前 `git add -A` 自动提交；若 workingDir 只是父仓库（例如编排器主仓库）的子目录，
 * 则必须跳过，防止误把宿主仓库的未提交改动卷入卡片提交。
 */
export async function verifyGitRepoRootBoundary(
  workingDir: string,
  gitRunner: (dir: string, cmd: string) => Promise<{ success: boolean; stdout: string; stderr?: string }> = runProjectGitCommand,
): Promise<{ allowed: boolean; repoRoot?: string; reason?: string }> {
  let targetReal: string;
  try {
    targetReal = fs.realpathSync(path.resolve(workingDir));
  } catch {
    targetReal = path.resolve(workingDir);
  }
  const topLevel = await gitRunner(workingDir, 'rev-parse --show-toplevel');
  if (!topLevel.success || !topLevel.stdout.trim()) {
    return { allowed: false, reason: 'workingDir 不是有效的 Git 仓库' };
  }
  let repoRootReal: string;
  try {
    repoRootReal = fs.realpathSync(path.resolve(topLevel.stdout.trim()));
  } catch {
    repoRootReal = path.resolve(topLevel.stdout.trim());
  }
  if (repoRootReal !== targetReal) {
    return {
      allowed: false,
      repoRoot: repoRootReal,
      reason: `workingDir (${targetReal}) 属于上级仓库 (${repoRootReal}) 的子目录，非独立仓库根`,
    };
  }
  return { allowed: true, repoRoot: repoRootReal };
}

async function ensureCleanWorktreeCommitted(card: Card, runId: string, workingDir?: string | null): Promise<void> {
  if (!workingDir) return;
  try {
    const { withGitTreeLock } = await import('../services/gitTreeMutex');
    const log = (message: string, isSafe = true) => createLog({
      id: Math.random().toString(36).substring(2, 9),
      runId, sender: 'system', message,
      isSafe, requiresApproval: false, isApproved: true,
      timestamp: new Date().toISOString(),
    });

    const boundary = await withGitTreeLock(workingDir, () => verifyGitRepoRootBoundary(workingDir, runProjectGitCommand));
    if (!boundary.allowed) {
      log(`⚠️ 跳过结算前自动提交：${boundary.reason}，避免误提交宿主仓库改动。`);
      return;
    }

    const status = await withGitTreeLock(workingDir, () => runProjectGitCommand(workingDir, 'status --porcelain'));
    if (!status.success || !status.stdout.trim()) return;

    const fileCount = status.stdout.trim().split('\n').length;
    log(`🧹 结算前发现 ${fileCount} 个未提交文件，自动提交并推送，保证跨机接力不丢代码。`);
    const add = await withGitTreeLock(workingDir, () => runProjectGitCommand(workingDir, 'add -A'));
    if (!add.success) {
      log(`自动暂存失败: ${(add.stderr || '').slice(0, 200)}`, false);
      return;
    }
    const commitMsg = `chore(${card.id}): ${card.title} — 结算前自动提交工作区改动`.replace(/[&|;`$<>]/g, '');
    const commit = await withGitTreeLock(workingDir, () => runProjectGitCommand(workingDir, `commit -m ${JSON.stringify(commitMsg)}`));
    if (!commit.success) {
      log(`自动提交失败: ${(commit.stderr || '').slice(0, 200)}`, false);
      return;
    }
    if (card.git_branch) {
      const push = await withGitTreeLock(workingDir, () => runProjectGitCommand(workingDir, `push -u origin ${card.git_branch}`));
      log(push.success
        ? `✅ 已自动推送分支 ${card.git_branch} 到远端。`
        : `⚠️ 分支自动推送失败（远端不可达或无权限），跨机接力可能需要人工 push: ${(push.stderr || push.stdout || '').slice(0, 200)}`,
        push.success);
      if (!push.success) {
        // E11 escalation: the auto-commit succeeded but the branch could not
        // reach the remote — downstream QA merges and failover nodes read the
        // remote tip, so this needs a human before the DAG advances.
        void notifyFeishu(`卡片改动自动推送失败（跨机接力需人工 push）：${card.title}`, [
          `**卡片:** ${card.title}`,
          `**分支:** ${card.git_branch}`,
          `**原因:** ${(push.stderr || push.stdout || '').trim().slice(0, 200)}`,
          '改动已本地提交；请人工 push 后再推进下游联调/部署。',
        ], { success: false });
      }
    }
  } catch { /* best effort */ }
}

/**
 * M-C2 记忆提炼落地：轮次记忆 → 卡片评论；教训/决策 → 项目账本
 * (memory/LESSONS.md、DECISIONS.md) + RAG 入库（归档层可检索）；成功轮次的
 * 可复用 SOP → memory/skills/。全部 best-effort，绝不影响结算主流程。
 */
async function persistMemoryNotes(card: Card, run: { workingDir?: string | null }, verdict: AcceptanceResult): Promise<void> {
  const mn = verdict.memoryNotes;
  if (!mn) return;

  if (mn.roundSummary) {
    try {
      addCardComment(card.id, '开发助手', `🧠 轮次记忆：${mn.roundSummary}`, 'system');
      addFleetEvent('memory_extract', `记忆提炼：${card.title}`, mn.roundSummary, card.id, card.board_id);
    } catch { /* best effort */ }
  }

  const board = getBoard(card.board_id);
  const workingDir = board?.working_dir || run.workingDir;
  if (!workingDir) return;

  if (mn.lessons.length > 0 || mn.decisions.length > 0) {
    contextMemory.appendMemoryLedger(workingDir, card.id, { lessons: mn.lessons, decisions: mn.decisions });

    // 归档层入库：同一批提炼作为一条 RAG 文档，向量检索可召回。
    try {
      const content = [
        `# 记忆提炼（${card.title}）`,
        mn.lessons.length > 0 ? `\n## 教训\n${mn.lessons.map(l => `- ${l}`).join('\n')}` : '',
        mn.decisions.length > 0 ? `\n## 决策\n${mn.decisions.map(d => `- ${d}`).join('\n')}` : '',
      ].filter(Boolean).join('\n');
      const docId = `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      createKnowledgeDoc({
        id: docId,
        title: `记忆提炼：${card.title}`.slice(0, 80),
        path: `memory/${card.board_id}/${docId}.md`,
        category: `memory/${(board?.title || card.board_id).slice(0, 40)}`,
        content,
        source: 'manual',
        tags: ['memory', '提炼'],
      });
      void (async () => {
        try {
          const { ingestDocument } = await import('../knowledge/collector');
          await ingestDocument(docId);
        } catch { /* embedding optional */ }
      })();
    } catch { /* best effort */ }
  }

  if (verdict.passed && mn.skill) {
    try {
      const { saveSkillSop } = await import('../services/contextMemory');
      const saved = saveSkillSop(workingDir, mn.skill);
      if (saved) {
        try {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId: (card as any).agent_run_id || 'settle',
            sender: 'system',
            message: `🎓 经验习得：新 SOP 已沉淀 → ${saved}`,
            isSafe: true, requiresApproval: false, isApproved: true,
            timestamp: new Date().toISOString(),
          });
        } catch { /* best effort */ }
      }
    } catch { /* best effort */ }
  }
}

/**
 * M-C6c: the worker's task-context.md protocol is prompt-enforced, but the
 * worker may skip it — settlement must not depend on model discipline. When
 * the card branch has no task-context.md, generate a minimal one from the
 * card + verdict; when it exists, append the round memory if this round's
 * summary isn't already recorded. Then commit + push (best-effort), so the
 * cross-machine handoff always finds the memory ON the branch.
 */
export async function ensureTaskContextOnBranch(
  card: Card,
  workingDir: string,
  roundSummary: string,
  failedNotes: string[]
): Promise<void> {
  if (!card.git_branch || !workingDir) return;
  const { withGitTreeLock } = await import('../services/gitTreeMutex');
  await withGitTreeLock(workingDir, () => ensureTaskContextOnBranchLocked(card, workingDir, roundSummary, failedNotes));
}

async function ensureTaskContextOnBranchLocked(
  card: Card,
  workingDir: string,
  roundSummary: string,
  failedNotes: string[]
): Promise<void> {
  let previousBranch = '';
  try {
    const { runProjectGitCommand } = await import('../projectTooling');
    // The shared working tree may be on ANY branch right now — this commit
    // must land on the CARD's branch, so check it out first (remote tip
    // preferred) and restore the previous branch afterwards.
    const prev = await runProjectGitCommand(workingDir, 'rev-parse --abbrev-ref HEAD');
    previousBranch = prev.success ? prev.stdout.trim() : '';
    const atRemote = await runProjectGitCommand(workingDir, `checkout -B ${card.git_branch} origin/${card.git_branch}`);
    if (!atRemote.success) {
      const fresh = await runProjectGitCommand(workingDir, `checkout -B ${card.git_branch}`);
      if (!fresh.success) return;
    }

    const file = path.join(workingDir, 'task-context.md');
    const today = new Date().toISOString().slice(0, 10);
    const exists = fs.existsSync(file);
    let body = exists ? fs.readFileSync(file, 'utf8') : '';
    let changed = false;

    if (!exists) {
      const decisions = readCardDecisions(workingDir, card.id).map(d => `- ${d}`).join('\n');
      body = [
        `# 任务记忆：${card.title}`,
        '',
        '## 需求要点',
        (card.description || '见看板卡片').replace(/\s+/g, ' ').slice(0, 300),
        '',
        '## 关键决定',
        decisions || '- （本轮无明确决策）',
        '',
        '## 遗留问题',
        failedNotes.length > 0 ? failedNotes.map(f => `- ${f}`).join('\n') : '- 无',
        '',
        '## 验证方式',
        `- ${(card as any).verify_command || (Array.isArray(card.acceptance) && card.acceptance[0]) || '见卡片验收标准'}`,
      ].join('\n');
      changed = true;
    }
    if (roundSummary && !body.includes(roundSummary.slice(0, 60))) {
      body = `${body.replace(/\s*$/, '')}\n\n## 轮次记忆（${today}${exists ? '' : '，结算自动生成'}）\n- ${roundSummary.slice(0, 300)}\n`;
      changed = true;
    }
    if (!changed) return;

    fs.writeFileSync(file, body);
    const safe = (s: string) => s.replace(/[&|;`$<>]/g, '');
    await runProjectGitCommand(workingDir, 'add task-context.md');
    const commit = await runProjectGitCommand(workingDir, `commit -m ${JSON.stringify(`docs(task-context): 结算自动补任务记忆 [${safe(card.id)}]`)}`);
    if (commit.success) {
      await runProjectGitCommand(workingDir, `push -u origin ${safe(card.git_branch)}`);
      createLog({
        id: Math.random().toString(36).substring(2, 9),
        runId: (card as any).agent_run_id || 'settle',
        sender: 'system',
        message: `📎 任务记忆已自动${exists ? '追加轮次记忆并' : ''}提交到分支 ${card.git_branch}（跨机接力前情就绪）`,
        isSafe: true, requiresApproval: false, isApproved: true,
        timestamp: new Date().toISOString(),
      });
    }
  } catch { /* best effort — memory is an enhancement, never breaks settlement */ }
  finally {
    // Restore the shared working tree so concurrent runs are not disturbed.
    try {
      if (previousBranch) {
        const { runProjectGitCommand } = await import('../projectTooling');
        await runProjectGitCommand(workingDir, `checkout -B ${previousBranch}`);
      }
    } catch { /* best effort */ }
  }
}

/** Pull this card's decision lines from the project ledger (dedupe-safe). */
function readCardDecisions(workingDir: string, cardId: string): string[] {
  try {
    return contextMemory.readProjectMemory(workingDir)
      .decisions.split('\n')
      .filter(l => l.includes(`[${cardId}]`))
      .map(l => l.replace(/^-\s*\d{4}-\d{2}-\d{2}\s*\[[^\]]*\]\s*/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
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

      // E8 智能容灾接力（上限 2 次跨节点切换）：
      //  - 危险操作拦截：绝不自动重试，交人工复核；
      //  - 限流 (429/quota)、单节点鉴权过期 (codex/zcode/codearts 401)、目录未信任、SSH 掉线、超时：
      //    均自动排除故障节点（若是本机鉴权失效也排除同引擎本机节点）并切换至其他通过预检的健康节点接力！
      try {
        const runLogs = getLogs(runId);
        const dangerInLogs = runLogs.some(l => String(l.message || '').includes('危险操作标记'));
        const errSnippet = runLogs
          .filter(l => l.sender === 'error' || l.sender === 'system' || l.sender === 'result')
          .slice(-6)
          .map(l => String(l.message || ''))
          .join('\n');
        const diag = classifyAgentError(errSnippet || run.status, run.executor || 'claude', {
          workingDir: run.workingDir,
        });
        const failedCount = getCardFailedRunCount(cardId);
        // Provider/supply failures (429 quota, SSH offline, untrusted folder, cross-executor auth)
        // allow up to 2 cross-node failover hops; generic failures keep the one-shot E8 cap (1).
        const isSupplyFailover =
          diag.category === 'quota' ||
          diag.category === 'network_ssh' ||
          diag.category === 'trust_permission' ||
          diag.category === 'auth';
        const maxFailoverAttempts = isSupplyFailover ? 2 : 1;

        if (dangerInLogs) {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId, sender: 'system',
            message: '⛔ 检测到危险操作拦截，不自动换机重试——等待人工复核。',
            isSafe: true, requiresApproval: false, isApproved: true,
            timestamp: new Date().toISOString(),
          });
        } else if (failedCount <= maxFailoverAttempts) {
          const activeMap = boardDispatchQueue.getActiveNodeCountsMap();
          const excludeNodeIds: string[] = [];
          if (run.node_id) excludeNodeIds.push(run.node_id);

          // If local CLI failed with auth/config error, exclude other local nodes sharing the same executor
          // (so Codex 401 still fails over to Claude / Mac-137 / CodeArts / Antigravity,
          // while two local Claude nodes won't pointlessly retry the same expired credential).
          if (diag.category === 'auth' || diag.category === 'config_missing') {
            const sameLocalExecNodes = listAgentNodes()
              .filter(n => n.transport === 'local' && n.executor === (run.executor || 'claude'))
              .map(n => n.id);
            for (const nid of sameLocalExecNodes) {
              if (!excludeNodeIds.includes(nid)) excludeNodeIds.push(nid);
            }
          }

          const board = getBoard(card.board_id);
          const effectiveDir = board?.working_dir || run.workingDir || null;
          let selection: ReturnType<typeof selectBestNodeForCard> | null = null;
          try {
            selection = selectBestNodeForCard(
              { ...card, title: card.title, tags: card.tags, agent_role: card.agent_role },
              'auto',
              activeMap,
              { excludeNodeIds, workingDir: effectiveDir }
            );
          } catch {
            selection = null;
          }

          if (selection) {
            await boardDispatchQueue.enqueueOrDispatch({
              boardId: card.board_id,
              cardId,
              executor: selection.node.executor,
              nodeId: selection.node.id,
            });
            const reasonSummary = `${diag.badge} ${diag.title}`;
            addFleetEvent(
              'e8_retry',
              `自动换机重试（第 ${failedCount} 次）：${card.title}`,
              `原节点 ${run.node_id || 'auto'} 触发「${reasonSummary}」→ 已切换至「${selection.node.name}」继续执行`,
              card.id,
              card.board_id,
              selection.node.id
            );
            createLog({
              id: Math.random().toString(36).substring(2, 9),
              runId, sender: 'system',
              message: `🔁 自动换机重试（第 ${failedCount}/${maxFailoverAttempts} 次）：原节点触发 [${reasonSummary}]，已无缝转移至「${selection.node.name}」。`,
              isSafe: true, requiresApproval: false, isApproved: true,
              timestamp: new Date().toISOString(),
            });
            updateCardAgent(cardId, {
              agent_summary: `🔁 自动换机重试（第 ${failedCount} 次）：原节点 ${reasonSummary}，已转移至「${selection.node.name}」`,
            });
            void notifyFeishu(`🔁 已自动容灾接力：${card.title}`, [
              `**卡片:** ${card.title}`,
              `**原节点故障:** ${reasonSummary}（${run.node_id || 'auto'}）`,
              `**接力节点:** ${selection.node.name}`,
              `自动容灾上限 ${maxFailoverAttempts} 次；若接力节点仍失败将升级人工处理。`,
            ], { success: true });
          } else if (diag.category === 'auth' || diag.category === 'config_missing') {
            addFleetEvent('e8_credential', `凭据/配置类失败且无其他可用节点：${card.title}`, diag.hint, card.id, card.board_id);
            createLog({
              id: Math.random().toString(36).substring(2, 9),
              runId, sender: 'system',
              message: `${diag.badge} ${diag.title}，且当前无其他通过预检的健康节点可接力——${diag.hint}`,
              isSafe: true, requiresApproval: false, isApproved: true,
              timestamp: new Date().toISOString(),
            });
            void notifyFeishu(`${diag.badge} 需人工处理：${card.title}`, [
              `**卡片:** ${card.title}`,
              `**原因:** ${diag.title}`,
              `**修复建议:** ${diag.hint}`,
            ], { success: false });
          }
        }
      } catch (e: any) {
        try {
          updateCardAgent(cardId, { agent_summary: `自动换机重试未成功：${String(e?.message || e).slice(0, 120)}——等待人工处理` });
        } catch { /* ignore */ }
      }
      return;
    }

    // Branch-as-context protocol: commit & push any work the agent left in the
    // working tree before judging acceptance (M1 cross-machine handoff).
    await ensureCleanWorktreeCommitted(card, runId, run.workingDir);

    // Live DevServer Restart + Real-Env Smoke Check (for Web/API service repos):
    // releases any stale port occupant, boots fresh code, and probes GET / + safe GET APIs
    // so DB migration / runtime 500 bugs are caught BEFORE human review or Done.
    let smokeCheck: LiveSmokeCheckResult | null = null;
    if (run.workingDir && isWebOrApiServiceDir(run.workingDir)) {
      try {
        smokeCheck = await runLiveDevServerSmokeCheck(card.board_id, run.workingDir, {
          acceptanceCriteria: Array.isArray(card.acceptance) ? card.acceptance : [],
        });
        if (!smokeCheck.skipped) {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId,
            sender: 'verification',
            message: smokeCheck.passed
              ? `🚀 ${smokeCheck.summary}`
              : `🚨 ${smokeCheck.summary}${smokeCheck.errorDetail ? `\n详情: ${smokeCheck.errorDetail}` : ''}`,
            isSafe: smokeCheck.passed,
            requiresApproval: false,
            isApproved: true,
            timestamp: new Date().toISOString(),
          });
        }
      } catch (e: any) {
        smokeCheck = null;
        try {
          createLog({
            id: Math.random().toString(36).substring(2, 9),
            runId, sender: 'system',
            message: `⚠️ 真机冒烟校验异常跳过：${String(e?.message || e).slice(0, 150)}`,
            isSafe: true, requiresApproval: false, isApproved: true,
            timestamp: new Date().toISOString(),
          });
        } catch {}
      }
    }

    const verdict = await judgeAcceptance(cardId, runId, smokeCheck);
    // Persist per-criterion verdicts so the board can show "3/5 达标" and the
    // next dispatch can inject the unmet criteria.
    updateCard(cardId, { acceptance_results: verdict.results });

    // M-C2 记忆提炼落地（轮次记忆/账本/RAG/SOP）——成功与失败轮次都提炼。
    try {
      await persistMemoryNotes(card, run, verdict);
    } catch { /* best effort */ }

    // M-C6c 任务记忆保障：Worker 忘写 task-context.md 时由代码补齐并提交，
    // 跨机接力与下游联调始终能在分支上找到前情。
    try {
      const ctxDir = getBoard(card.board_id)?.working_dir || run.workingDir;
      await ensureTaskContextOnBranch(
        card, ctxDir || '',
        verdict.memoryNotes?.roundSummary || verdict.summary,
        verdict.failedCriteria.slice(0, 3)
      );
    } catch { /* best effort */ }

    // M5 分角色画像: deep-pipeline runs don't pass through runAgentNodeStep,
    // so settlement is where their per-role stats get recorded.
    try {
      if (run.node_id) {
        const seconds = Math.max(0, (Date.parse(run.updatedAt || '') - Date.parse(run.createdAt || '')) / 1000);
        recordAgentNodeRoleStats(run.node_id, String(card.agent_role || 'general'), verdict.passed, seconds, run.currentTokens || 0);
      }
    } catch { /* best effort */ }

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

    // Automatically reconcile checklist items against acceptance & run evidence
    // BEFORE building the delivery report so both the UI and Feishu reflect real progress.
    try {
      const checklist = listChecklistItems(cardId);
      const pending = checklist.filter((i: any) => !i.done);
      let newlyChecked = 0;
      if (pending.length > 0) {
        if (verdict.passed) {
          for (const item of pending) {
            updateChecklistItem(item.id, { done: 1 });
            newlyChecked++;
          }
        } else if (verdict.results.some(r => r.passed)) {
          // Partial pass: ask review model which specific checklist items are objectively completed
          const accText = verdict.results
            .map((r, idx) => `${idx + 1}. [${r.passed ? 'PASS' : 'FAIL'}] ${r.criterion} — ${r.reason}`)
            .join('\n');
          const todoText = pending
            .map((item: any, idx: number) => `${idx}. ${item.title}`)
            .join('\n');
          const raw = await callUnifiedLlm({
            model: selectModelForTask('review'),
            systemInstruction: '你是严格但客观的研发进度核销员。只把已有明确通过的验收项或执行证据支撑的开发清单项标为已完成，无法确认或未通过验收的保持未完成。',
            prompt: `任务：${card.title}\n\n验收结论：\n${accText}\n\n验收总结：${verdict.summary || ''}\n\n待核销开发事项清单（索引从 0 开始）：\n${todoText}\n\n请返回已客观完成的索引数组 completedIndices。`,
            schema: {
              type: Type.OBJECT,
              properties: {
                completedIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
              required: ['completedIndices'],
            },
          });
          const parsed = extractJsonFromLlm(raw, { completedIndices: [] }, 'reconcileChecklist');
          const indices: number[] = Array.isArray(parsed?.completedIndices) ? parsed.completedIndices : [];
          for (const idx of indices) {
            const item = pending[idx];
            if (item && !item.done) {
              updateChecklistItem(item.id, { done: 1 });
              newlyChecked++;
            }
          }
        }
        if (newlyChecked > 0) {
          const updatedChecklist = listChecklistItems(cardId);
          const doneNow = updatedChecklist.filter((i: any) => i.done).length;
          try {
            createLog({
              id: Math.random().toString(36).substring(2, 9),
              runId,
              sender: 'system',
              message: `☑️ 开发事项清单自动核销：新增勾选 ${newlyChecked} 项（当前完成 ${doneNow}/${updatedChecklist.length}）。`,
              isSafe: true, requiresApproval: false, isApproved: true,
              timestamp: new Date().toISOString(),
            });
          } catch {}
          if (card.source && card.source !== 'local') {
            void pushChecklistToSource(cardId).catch(() => {});
          }
        }
      }
    } catch { /* best effort */ }

    const delivery = await generateDeliveryReport(cardId, runId);

    // Archive task execution summary & impact analysis into the project's local knowledge base (.knowledge/tasks/<cardId>/)
    try {
      const { archiveTaskToProjectKnowledge } = await import('../services/projectKnowledgeService');
      await archiveTaskToProjectKnowledge(cardId, runId);
    } catch { /* best effort */ }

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

      // Deploy Matrix: run the card's per-machine deploy targets after
      // acceptance. Default is approval-gated (manual trigger from the card
      // detail "执行部署矩阵" button); auto-run only when the owner has
      // explicitly disabled the gate via `deploy_requires_approval` = '0'.
      const deployTargets = Array.isArray((card as any).deploy_targets) ? (card as any).deploy_targets : [];
      if (deployTargets.length > 0 && getSetting('deploy_requires_approval', '1') !== '0') {
        // 审批门开：发飞书审批卡片（含按钮提示）+ 卡片评论，执行入口在看板按钮
        try {
          const { createReleaseApproval } = await import('../services/larkApprovalService');
          await createReleaseApproval({
            boardId: card.board_id,
            version: `deploy-${new Date().toISOString().slice(0, 10)}-${card.id.slice(-4)}`,
            title: `部署审批：${card.title}`.slice(0, 60),
            description: `验收已通过，${deployTargets.length} 台目标机器待部署。执行入口：看板卡片详情「执行部署矩阵」按钮。`,
            cardIds: [card.id],
            cards: [card],
            applicant: 'Deploy Matrix',
            workingDir: run.workingDir || '',
          });
          addCardComment(card.id, '开发助手', `🔐 部署待审批：${deployTargets.length} 台目标机器（飞书审批卡片已推送）。执行入口：卡片详情「执行部署矩阵」按钮。`, 'system');
          addFleetEvent('deploy_pending', `部署待审批：${card.title}`, `${deployTargets.length} 台目标机器`, card.id, card.board_id);
        } catch { /* best effort */ }
      }
      if (deployTargets.length > 0 && getSetting('deploy_requires_approval', '1') === '0') {
        try {
          const { executeDeployTargets } = await import('../services/deployMatrixService');
          await executeDeployTargets(card, run.workingDir);
        } catch { /* best effort — results land in the card comments */ }
      }

      // K0: Sprint auto-settle — when the last card of an active sprint is
      // done, complete the sprint and announce it (Sprint 更新闭环).
      try {
        const { maybeCompleteSprint } = await import('../services/sprintService');
        if (maybeCompleteSprint(card.board_id, (card as any).sprint_id)) {
          void notifyFeishu(`🏁 Sprint 全部交付完成`, [
            `**看板:** ${card.board_id}`,
            `**Sprint:** ${(card as any).sprint_id}`,
            '所有卡片均已验收通过，Sprint 已自动完结。',
          ], { success: true });
        }
      } catch { /* best effort */ }

      // Super-Agent Event-Driven DAG Auto-Advance:
      // Automatically unlock and dispatch downstream dependent cards (e.g. QA Integration -> Deploy)
      // and settle parent Epic card if all sibling sub-cards are done.
      try {
        await advanceDependentCards(card.board_id, cardId);
      } catch { /* best effort */ }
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

// ─── Super-Agent Multi-Role Decomposition & Event-Driven DAG Auto-Advance ───

export interface SubCardSpec {
  role: AgentRole;
  title: string;
  description: string;
  todos: string[];
  acceptance: string[];
  verifyCommand?: string | null;
  deployCommand?: string | null;
  dependsOnRoles?: AgentRole[];
}

export interface MultiRoleDecomposeResult {
  parentCardId: string;
  apiContract: string;
  createdCards: Card[];
  autoDispatchedCardIds: string[];
}

/**
 * Super-Agent Router: Decompose an Epic / Feature card into multi-role sub-cards
 * (e.g., Backend + Frontend -> QA Integration -> Target Machine Deploy) with
 * shared API Contract, Git branch protocol, topological `depends_on` edges,
 * and automatic AgentNode role+quota assignment.
 */
export async function decomposeCardToSubCards(
  boardId: string,
  cardId: string,
  opts?: { autoDispatchReady?: boolean; includeDeploy?: boolean }
): Promise<MultiRoleDecomposeResult> {
  const parentCard = getCard(cardId);
  if (!parentCard || parentCard.board_id !== boardId) {
    throw new Error('母卡片不存在');
  }

  let nodesSummary = '';
  try {
    const nodes = listAgentNodes();
    if (nodes.length > 0) {
      nodesSummary = `\n【当前可用 Agent 节点池】\n` + nodes.map(n =>
        `- ${n.name} (id: ${n.id}, 连接: ${n.transport}, 专长角色: ${n.roles.join(',')}, 说明: ${n.capabilities_desc || '无'})`
      ).join('\n');
    }
  } catch { /* optional */ }

  const includeDeploy = opts?.includeDeploy !== false;

  const prompt = `你是 Super-Agent 架构中的 Router（项目总管）。请将以下需求卡片拆解为多角色协同开发的子卡片 DAG 工作流（前端、后端、联调测试${includeDeploy ? '、拉取部署' : ''}）。

母卡标题：${parentCard.title}
母卡描述：${parentCard.description || '（无）'}
${nodesSummary}${buildMemoryContext(boardId)}

拆解要求：
1. apiContract：前后端协同的共享接口/数据结构契约（简明列出核心 API 路径、请求/响应字段约定，确保前后端并行开发时字段对齐）。
2. subCards：按角色拆分为 3~4 张子卡片：
   - role="backend"：后端接口与数据逻辑开发（可与前端并行，dependsOnRoles: []）
   - role="frontend"：前端页面与交互对接（可与后端并行，遵循 apiContract，dependsOnRoles: []）
   - role="qa"：前后端联调、分支合并与自动化测试验证（dependsOnRoles: ["backend", "frontend"]）
   ${includeDeploy ? '- role="deploy"：在目标机器拉取最新代码、构建与重启部署验证（dependsOnRoles: ["qa"]）' : ''}
3. 每张子卡包含：
   - role: "backend" | "frontend" | "qa" | "deploy"
   - title: 清晰的子任务标题（带【后端】/【前端】/【联调验证】/【部署上线】前缀）
   - description: 具体实现说明
   - todos: 2-5 条具体待办步骤
   - acceptance: 2-4 条客观可核验的验收标准
   - verifyCommand: 客观验证命令（如 npm test / npm run build，可选）
   - deployCommand: 仅 deploy 角色填写的拉取与部署指令（如 "git pull origin main && npm run build"，可选）
   - dependsOnRoles: 依赖的前置角色数组

只输出 JSON：
{
  "apiContract": "...",
  "subCards": [
    {
      "role": "backend",
      "title": "【后端】...",
      "description": "...",
      "todos": ["..."],
      "acceptance": ["..."],
      "verifyCommand": "npm test",
      "deployCommand": null,
      "dependsOnRoles": []
    }
  ]
}`;

  const raw = await callUnifiedLlm({
    systemInstruction: '你是 Super-Agent 分布式研发调度总管，擅长将复杂需求按【契约先行 -> 前后端并行 -> 联调验证 -> 自动拉取部署】拆解为高内聚的子卡片 DAG。',
    prompt,
    model: selectModelForTask('review'),
    schema: {
      type: Type.OBJECT,
      properties: {
        apiContract: { type: Type.STRING },
        subCards: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              role: { type: Type.STRING },
              title: { type: Type.STRING },
              description: { type: Type.STRING },
              todos: { type: Type.ARRAY, items: { type: Type.STRING } },
              acceptance: { type: Type.ARRAY, items: { type: Type.STRING } },
              verifyCommand: { type: Type.STRING, nullable: true },
              deployCommand: { type: Type.STRING, nullable: true },
              dependsOnRoles: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['role', 'title', 'description', 'todos', 'acceptance'],
          },
        },
      },
      required: ['apiContract', 'subCards'],
    },
  });

  const parsed = extractJsonFromLlm(raw, {}, 'decomposeCardToSubCards');
  const apiContract = typeof parsed.apiContract === 'string' ? parsed.apiContract.trim() : '';
  const rawSubCards: any[] = Array.isArray(parsed.subCards) ? parsed.subCards : [];

  if (rawSubCards.length === 0) {
    throw new Error('多角色拆解未返回有效子卡片');
  }

  const shortRef = (parentCard.external_ref || parentCard.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || 'task';
  const roleToCardId = new Map<string, string>();
  const createdIds: Array<{ id: string; role: AgentRole; dependsOnRoles: string[] }> = [];

  const activeCounts = boardDispatchQueue.getActiveNodeCountsMap();
  const simulatedCounts = new Map<string, number>(activeCounts);

  for (let i = 0; i < rawSubCards.length; i++) {
    const sc = rawSubCards[i];
    const role: AgentRole = ['frontend', 'backend', 'qa', 'deploy', 'architect'].includes(sc.role)
      ? sc.role
      : 'general';
    const title = String(sc.title || `[${role.toUpperCase()}] ${parentCard.title}`).trim();
    const contractBlock = apiContract ? `\n\n### 共享接口契约 (API Contract)\n${apiContract}` : '';
    const desc = `${String(sc.description || '').trim()}${contractBlock}`;
    const todos = Array.isArray(sc.todos) ? sc.todos.map(String).filter(Boolean).slice(0, 8) : [];
    const acceptance = Array.isArray(sc.acceptance) ? sc.acceptance.map(String).filter(Boolean).slice(0, 6) : [];
    const verifyCmdRaw = typeof sc.verifyCommand === 'string' ? sc.verifyCommand.trim() : '';
    const verifyCommand = verifyCmdRaw && isSafeVerifyCommand(verifyCmdRaw) ? verifyCmdRaw : null;
    const deployCommand = typeof sc.deployCommand === 'string' && sc.deployCommand.trim() ? sc.deployCommand.trim() : null;

    // Pick best AgentNode for this role (respecting project-level enabled_node_ids & role_node_bindings)
    let assignedNodeId: string | null = null;
    try {
      const sel = selectBestNodeForCard({ board_id: boardId, title, agent_role: role, tags: [role] }, 'auto', simulatedCounts);
      assignedNodeId = sel.node.id;
      simulatedCounts.set(sel.node.id, (simulatedCounts.get(sel.node.id) || 0) + 1);
    } catch { /* fallback to auto at dispatch time */ }

    const defaultBranch =
      role === 'backend' ? `feat/${shortRef}-be`
      : role === 'frontend' ? `feat/${shortRef}-fe`
      : role === 'qa' ? `int/${shortRef}-qa`
      : 'main';

    const newCardId = createCard({
      board_id: boardId,
      sprint_id: parentCard.sprint_id || undefined,
      title,
      description: desc,
      status: 'todo',
      priority: parentCard.priority ?? 2,
      tags: Array.from(new Set([...(parentCard.tags || []), role, 'sub-card'])),
      acceptance,
      verify_command: verifyCommand,
      agent_role: role,
      assigned_node_id: assignedNodeId,
      parent_card_id: cardId,
      git_branch: defaultBranch,
      deploy_command: deployCommand,
      grid_x: (i % 3) * 4,
      grid_y: (parentCard.grid_y || 0) + 2 + Math.floor(i / 3) * 2,
      grid_w: 4,
      grid_h: 2,
    });

    for (let tIdx = 0; tIdx < todos.length; tIdx++) {
      createChecklistItem({ card_id: newCardId, title: todos[tIdx], done: 0, sort_index: tIdx });
    }

    roleToCardId.set(role, newCardId);
    createdIds.push({
      id: newCardId,
      role,
      dependsOnRoles: Array.isArray(sc.dependsOnRoles) ? sc.dependsOnRoles.map(String) : [],
    });
  }

  // Second pass: wire `depends_on` using the created card IDs
  for (const item of createdIds) {
    let depCardIds = item.dependsOnRoles
      .map(r => roleToCardId.get(r))
      .filter((id): id is string => Boolean(id && id !== item.id));

    // Default topology safety: if QA has no explicit deps, make it depend on FE & BE
    if (depCardIds.length === 0 && item.role === 'qa') {
      depCardIds = ['backend', 'frontend']
        .map(r => roleToCardId.get(r))
        .filter((id): id is string => Boolean(id && id !== item.id));
    }
    // If Deploy has no explicit deps, make it depend on QA (or FE/BE)
    if (depCardIds.length === 0 && item.role === 'deploy') {
      const qaId = roleToCardId.get('qa');
      if (qaId) {
        depCardIds = [qaId];
      } else {
        depCardIds = ['backend', 'frontend']
          .map(r => roleToCardId.get(r))
          .filter((id): id is string => Boolean(id && id !== item.id));
      }
    }

    if (depCardIds.length > 0) {
      updateCard(item.id, { depends_on: depCardIds } as any);
    }
  }

  // Update parent Epic card summary & contract
  const updatedParentDesc = [
    parentCard.description || '',
    apiContract ? `\n\n---\n### 🤝 Super-Agent 共享接口契约\n${apiContract}` : '',
    `\n\n### 🗂️ 已拆解子任务卡片 (${createdIds.length} 张)\n` +
      createdIds.map((c, idx) => `${idx + 1}. \`${c.role.toUpperCase()}\` — ID: \`${c.id}\``).join('\n'),
  ].filter(Boolean).join('');

  updateCard(cardId, {
    description: updatedParentDesc,
    status: parentCard.status === 'backlog' ? 'in_progress' : parentCard.status,
    agent_summary: `已按角色拆分为 ${createdIds.length} 张协同子卡片（前后端并行 → 联调验证 → 自动部署）`,
  });

  const createdCards = createdIds.map(c => getCard(c.id)).filter(Boolean);
  const autoDispatchedCardIds: string[] = [];

  if (opts?.autoDispatchReady) {
    for (const c of createdCards) {
      const depStatus = checkCardDependencies(c.id);
      if (!depStatus.blocked) {
        try {
          let executor = 'claude';
          if (c.assigned_node_id) {
            const node = listAgentNodes().find(n => n.id === c.assigned_node_id);
            if (node) executor = node.executor;
          }
          await boardDispatchQueue.enqueueOrDispatch({
            boardId,
            cardId: c.id,
            executor,
            nodeId: c.assigned_node_id || 'auto',
          });
          autoDispatchedCardIds.push(c.id);
        } catch { /* best effort */ }
      }
    }
  }

  return {
    parentCardId: cardId,
    apiContract,
    createdCards: createdIds.map(c => getCard(c.id)).filter(Boolean),
    autoDispatchedCardIds,
  };
}

/**
 * Event-Driven DAG Auto-Advance:
 * Called when `completedCardId` finishes and passes acceptance (`status === 'done'`).
 * 1. Finds any downstream cards on the same board whose `depends_on` includes `completedCardId`.
 * 2. If all dependencies of a downstream card are now `'done'`, automatically dispatches it!
 * 3. If `completedCardId` has a `parent_card_id` and all sibling sub-cards are `'done'`,
 *    marks the parent Epic card as `'done'`.
 */
export async function advanceDependentCards(
  boardId: string,
  completedCardId: string
): Promise<{ triggeredCardIds: string[]; parentSettled: boolean }> {
  // Ensure the completed card's concurrency slot is released before dispatching downstream cards
  try {
    await boardDispatchQueue.notifyDispatchFinished(completedCardId);
  } catch { /* best effort */ }

  const allCards = listCards(boardId);
  const completedCard = allCards.find(c => c.id === completedCardId);
  const triggeredCardIds: string[] = [];

  for (const candidate of allCards) {
    if (candidate.id === completedCardId) continue;
    const deps: string[] = Array.isArray(candidate.depends_on) ? candidate.depends_on : [];
    if (!deps.includes(completedCardId)) continue;

    // Only auto-trigger cards that are waiting in backlog/todo and not already running/queued
    if (!['backlog', 'todo'].includes(candidate.status)) continue;
    if (candidate.agent_status === 'running' || candidate.agent_status === 'queued') continue;

    const depCheck = checkCardDependencies(candidate.id);
    if (!depCheck.blocked) {
      try {
        let executor = 'claude';
        const nodes = listAgentNodes();
        if (candidate.assigned_node_id && candidate.assigned_node_id !== 'auto') {
          const matched = nodes.find(n => n.id === candidate.assigned_node_id);
          if (matched) executor = matched.executor;
        }
        updateCardAgent(candidate.id, {
          agent_summary: `⚡ 前置依赖【${completedCard?.title || completedCardId}】已完成，系统事件驱动自动唤醒派发`,
        });
        await boardDispatchQueue.enqueueOrDispatch({
          boardId,
          cardId: candidate.id,
          executor,
          nodeId: candidate.assigned_node_id || 'auto',
        });
        triggeredCardIds.push(candidate.id);
      } catch (err: any) {
        updateCardAgent(candidate.id, {
          agent_status: 'failed',
          agent_summary: `前置依赖已满足，但自动唤醒派发失败: ${err?.message || err}`,
        });
      }
    }
  }

  // Check if parent Epic card is now completely done
  let parentSettled = false;
  if (completedCard?.parent_card_id) {
    const parentId = completedCard.parent_card_id;
    const refreshedCards = listCards(boardId);
    const siblings = refreshedCards.filter(c => c.parent_card_id === parentId);
    if (siblings.length > 0 && siblings.every(s => s.status === 'done')) {
      updateCard(parentId, {
        status: 'done',
        agent_status: 'completed',
        agent_summary: `🎉 所有 ${siblings.length} 张协同子卡片（前端/后端/联调/部署）均已验收完成！`,
      });
      parentSettled = true;
    }
  }

  return { triggeredCardIds, parentSettled };
}
