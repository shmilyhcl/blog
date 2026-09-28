/**
 * Board dispatch helpers — target goal assembly and agent log summarization.
 */

export function buildTargetGoal(card: {
  title: string;
  description: string | null;
  acceptance?: string[] | null;
  acceptance_results?: Array<{ criterion: string; passed: boolean; reason?: string }> | null;
  checklist?: Array<{ title: string; done?: number | boolean }> | null;
}): string {
  const parts: string[] = [card.title];
  if (card.description) parts.push(card.description);

  // Decomposed todo list — the agent should work through these.
  const todos = (card.checklist || []).map(i => i.title).filter(Boolean);
  if (todos.length > 0) {
    parts.push(`【待办清单】\n${todos.map((t, i) => `${i + 1}. ${t}`).join('\n')}`);
  }

  // Acceptance criteria — the delivery gate will judge against these.
  if (Array.isArray(card.acceptance) && card.acceptance.length > 0) {
    parts.push(`【验收标准 — 完成前逐条自查】\n${card.acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}`);
  }

  // Unmet criteria from the previous acceptance round — the retry must fix
  // these specifically instead of rerunning blind.
  const failed = (card.acceptance_results || []).filter(r => r && r.passed === false);
  if (failed.length > 0) {
    parts.push(`【上一轮验收未通过 — 本轮必须优先修复】\n${failed.map(r => `- ${r.criterion}${r.reason ? `（${r.reason}）` : ''}`).join('\n')}`);
  }

  return parts.join('\n\n');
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
