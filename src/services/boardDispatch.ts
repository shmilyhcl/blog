/**
 * Board dispatch helpers — target goal assembly and agent log summarization.
 */

export function buildTargetGoal(card: { title: string; description: string | null }): string {
  return card.description ? `${card.title}\n\n${card.description}` : card.title;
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
