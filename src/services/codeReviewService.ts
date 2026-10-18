import { callUnifiedLlm, extractJsonFromLlm, selectModelForTask, Type } from '../llm';
import { getCardGitDiff } from '../projectTooling';
import { createChecklistItem, getSetting, setSetting } from '../db/sqlite';

export type ReviewSeverity = 'blocker' | 'warning' | 'suggestion';

export interface CodeReviewIssue {
  id: string;
  severity: ReviewSeverity;
  file: string;
  line?: number;
  title: string;
  description: string;
  suggestion?: string;
  adopted?: boolean;
}

export interface CodeReviewReport {
  id: string;
  boardId: string;
  cardId?: string;
  passed: boolean;
  score: number; // 0-100
  summary: string;
  totalIssues: number;
  blockersCount: number;
  warningsCount: number;
  suggestionsCount: number;
  issues: CodeReviewIssue[];
  filesReviewed: string[];
  diffSnippet: string;
  reviewedAt: string;
}

// In-memory cache for fast retrieval; also persisted via sqlite settings
const reportCache = new Map<string, CodeReviewReport>();

function makeCacheKey(boardId: string, cardId?: string): string {
  return cardId ? `review_${boardId}_card_${cardId}` : `review_${boardId}_repo`;
}

/**
 * Run comprehensive AI Code Review on a card or repo's current Git changes
 */
export async function runAiCodeReview(options: {
  boardId: string;
  cardId?: string;
  workingDir: string;
  diffOverride?: string;
  contextTitle?: string;
}): Promise<CodeReviewReport> {
  const { boardId, cardId, workingDir, diffOverride, contextTitle } = options;

  let diff = (diffOverride || '').trim();
  let filesReviewed: string[] = [];

  if (!diff) {
    try {
      const gitDiff = await getCardGitDiff(workingDir);
      diff = (gitDiff.diff || '').trim();
      filesReviewed = gitDiff.filesChanged || [];
    } catch {
      diff = '';
    }
  }

  const now = new Date().toISOString();
  const reportId = `cr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  // If there are literally no changes in working directory
  if (!diff) {
    const cleanReport: CodeReviewReport = {
      id: reportId,
      boardId,
      cardId,
      passed: true,
      score: 100,
      summary: '工作区代码干净，无待审查的代码变更 (Clean working tree)',
      totalIssues: 0,
      blockersCount: 0,
      warningsCount: 0,
      suggestionsCount: 0,
      issues: [],
      filesReviewed: [],
      diffSnippet: '',
      reviewedAt: now,
    };
    reportCache.set(makeCacheKey(boardId, cardId), cleanReport);
    try { setSetting(makeCacheKey(boardId, cardId), JSON.stringify(cleanReport)); } catch {}
    return cleanReport;
  }

  // Extract file names if not yet populated
  if (filesReviewed.length === 0) {
    const regex = /^diff --git a\/(.+?) b\//gm;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(diff)) !== null) {
      if (match[1]) filesReviewed.push(match[1]);
    }
  }

  // Truncate diff to ~25,000 chars to avoid exceeding token limit while keeping essence
  const diffSnippet = diff.length > 25000 ? diff.slice(0, 25000) + '\n...[Diff truncated for review]...' : diff;

  const model = selectModelForTask('review');
  const prompt = `你是一位资深架构师与代码安全专家（Senior Technical Lead & Security Auditor）。
请针对以下项目的 Git Diff 变更进行深度、客观、专业且严格的代码审查（Code Review）。

【任务上下文】${contextTitle ? `卡片/任务: ${contextTitle}` : '工作区代码变更审查'}
【变更文件】${filesReviewed.join(', ') || '根据 Diff 分析'}

【核心审查维度（四道防线）】
1. 🛡️ 安全漏洞（Security & Vulnerabilities）：SQL/命令注入、XSS、敏感数据泄露、未校验输入、路径穿越越权。
2. 🐛 健壮性与Bug（Reliability & Bugs）：空指针/未定义错误、未捕获的 Promise rejection、边界值溢出、死循环、竞态条件、资源泄露。
3. 📐 代码质量与架构（Quality & Architecture）：逻辑重复冗余、魔法数值、破坏封装、异常抑制。
4. 🧪 测试与验证（Testability & Verification）：关键业务变更是否包含配套的单测或断言覆盖。

【问题严重度分级】
- blocker: 严重缺陷、安全漏洞、必现崩溃风险、未处理严重异常（合并前必须修复）。
- warning: 潜在隐患、缺少边界容错、性能瓶颈、缺少单测。
- suggestion: 优化建议、代码风格、规范命名、提升可读性。

【评分标准】
- 满分 100 分。
- 每个 blocker 扣 25 分，每个 warning 扣 10 分，每个 suggestion 扣 3 分。
- 最低 0 分，最高 100 分。
- 只有当 score >= 80 且 blocker === 0 时，passed 才为 true。

【Git Diff 内容】
\`\`\`diff
${diffSnippet}
\`\`\`

请输出纯 JSON，必须严格遵循以下结构：
{
  "score": 85,
  "passed": true,
  "summary": "一到两句话精炼总结本次变更质量与主要风险点",
  "issues": [
    {
      "severity": "blocker" | "warning" | "suggestion",
      "file": "变更发生的文件相对路径",
      "line": 123,
      "title": "问题的简短描述（10字以内）",
      "description": "详细分析缺陷成因与可能引发的后果",
      "suggestion": "具体清晰的修复建议或代码示例"
    }
  ]
}`;

  try {
    const raw = await callUnifiedLlm({
      model,
      systemInstruction: '你是一位严格但具备建设性的代码审查专家。只返回合法的 JSON 对象，不添加任何 markdown 以外的闲聊内容。',
      prompt,
      schema: {
        type: Type.OBJECT,
        properties: {
          score: { type: Type.INTEGER },
          passed: { type: Type.BOOLEAN },
          summary: { type: Type.STRING },
          issues: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                severity: { type: Type.STRING },
                file: { type: Type.STRING },
                line: { type: Type.INTEGER },
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                suggestion: { type: Type.STRING },
              },
              required: ['severity', 'file', 'title', 'description'],
            },
          },
        },
        required: ['score', 'passed', 'summary', 'issues'],
      },
    });

    const parsed = extractJsonFromLlm(raw, {}, 'runAiCodeReview');

    const issues: CodeReviewIssue[] = Array.isArray(parsed.issues)
      ? parsed.issues.map((it: any, idx: number) => {
          const sev: ReviewSeverity = ['blocker', 'warning', 'suggestion'].includes(it.severity)
            ? it.severity
            : 'warning';
          return {
            id: `rev_iss_${Date.now()}_${idx}`,
            severity: sev,
            file: String(it.file || filesReviewed[0] || 'unknown'),
            line: typeof it.line === 'number' ? it.line : undefined,
            title: String(it.title || '代码问题'),
            description: String(it.description || ''),
            suggestion: it.suggestion ? String(it.suggestion) : undefined,
            adopted: false,
          };
        })
      : [];

    const blockersCount = issues.filter(i => i.severity === 'blocker').length;
    const warningsCount = issues.filter(i => i.severity === 'warning').length;
    const suggestionsCount = issues.filter(i => i.severity === 'suggestion').length;

    let score = typeof parsed.score === 'number'
      ? Math.max(0, Math.min(100, Math.round(parsed.score)))
      : Math.max(0, 100 - blockersCount * 25 - warningsCount * 10 - suggestionsCount * 3);

    const passed = blockersCount === 0 && score >= 80;

    const report: CodeReviewReport = {
      id: reportId,
      boardId,
      cardId,
      passed,
      score,
      summary: parsed.summary || (passed ? '代码审查通过，未发现阻断性问题' : '代码审查未通过，存在需修复的缺陷'),
      totalIssues: issues.length,
      blockersCount,
      warningsCount,
      suggestionsCount,
      issues,
      filesReviewed,
      diffSnippet: diffSnippet.slice(0, 5000),
      reviewedAt: now,
    };

    reportCache.set(makeCacheKey(boardId, cardId), report);
    try { setSetting(makeCacheKey(boardId, cardId), JSON.stringify(report)); } catch {}

    return report;
  } catch (err: any) {
    // Graceful fallback report
    const fallbackReport: CodeReviewReport = {
      id: reportId,
      boardId,
      cardId,
      passed: false,
      score: 50,
      summary: `审查执行过程中遇到异常: ${err?.message || '未知错误'}`,
      totalIssues: 1,
      blockersCount: 0,
      warningsCount: 1,
      suggestionsCount: 0,
      issues: [
        {
          id: `rev_iss_err`,
          severity: 'warning',
          file: filesReviewed[0] || 'project',
          title: '审查服务异常',
          description: `调用大模型审查失败: ${err?.message || err}，请检查网络或配置的模型凭证`,
        },
      ],
      filesReviewed,
      diffSnippet: diffSnippet.slice(0, 2000),
      reviewedAt: now,
    };
    reportCache.set(makeCacheKey(boardId, cardId), fallbackReport);
    return fallbackReport;
  }
}

/**
 * Get the latest cached code review report for a card or board
 */
export function getLatestCodeReviewReport(boardId: string, cardId?: string): CodeReviewReport | null {
  const key = makeCacheKey(boardId, cardId);
  const mem = reportCache.get(key);
  if (mem) return mem;

  try {
    const raw = getSetting(key, null);
    if (raw) {
      const parsed = JSON.parse(raw);
      reportCache.set(key, parsed);
      return parsed;
    }
  } catch {}

  return null;
}

/**
 * Adopt a code review issue directly into the card's checklist as an actionable todo
 */
export function adoptReviewIssueToChecklist(
  boardId: string,
  cardId: string,
  issueId: string
): { success: boolean; itemId?: string; issue?: CodeReviewIssue } {
  const report = getLatestCodeReviewReport(boardId, cardId);
  if (!report) return { success: false };

  const issue = report.issues.find(i => i.id === issueId);
  if (!issue) return { success: false };

  const prefix = issue.severity === 'blocker' ? '【严重阻断】' : (issue.severity === 'warning' ? '【警告修复】' : '【优化建议】');
  const loc = issue.file ? ` (${issue.file}${issue.line ? `:${issue.line}` : ''})` : '';
  const todoTitle = `[代码审查] ${prefix}${loc} ${issue.title}`;

  const itemId = createChecklistItem({
    card_id: cardId,
    title: todoTitle,
    done: 0,
  });

  issue.adopted = true;
  // Update cache
  reportCache.set(makeCacheKey(boardId, cardId), report);
  try { setSetting(makeCacheKey(boardId, cardId), JSON.stringify(report)); } catch {}

  return { success: true, itemId, issue };
}
