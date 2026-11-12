/**
 * Sprint lifecycle helpers for the project kickoff pipeline (K0).
 * SQLite-only on purpose — both the kickoff service and the settle pipeline
 * import this, so it must never depend on pipeline modules (no cycles).
 */
import { listSprints, createSprint, activateSprint, completeSprint, getSprint, listCards } from '../db/sqlite';

/**
 * Return the board's active sprint, promoting the earliest planned sprint or
 * creating a dated one when neither exists. Used by the kickoff pipeline to
 * place every newly decomposed card into a sprint ("拆分包括 Sprints 下的任务").
 */
export function ensureActiveSprint(boardId: string): { id: string; created: boolean } {
  const sprints = listSprints(boardId);
  const active = sprints.find(s => s.status === 'active');
  if (active) return { id: active.id, created: false };

  const planned = sprints
    .filter(s => s.status === 'planned')
    .sort((a, b) => (a.sort_index ?? 0) - (b.sort_index ?? 0));
  if (planned.length > 0) {
    activateSprint(planned[0].id);
    return { id: planned[0].id, created: false };
  }

  const id = createSprint({
    board_id: boardId,
    title: `Sprint ${new Date().toISOString().slice(0, 10)}`,
    status: 'planned',
  });
  activateSprint(id);
  return { id, created: true };
}

/**
 * When every card of an active sprint is done, mark the sprint completed.
 * Returns true when a completion actually happened (caller may notify).
 */
export function maybeCompleteSprint(boardId: string, sprintId?: string | null): boolean {
  if (!sprintId) return false;
  const sprint = getSprint(sprintId);
  if (!sprint || sprint.status !== 'active') return false;
  const cards = listCards(boardId).filter(c => c.sprint_id === sprintId);
  if (cards.length === 0) return false;
  if (!cards.every(c => c.status === 'done')) return false;
  completeSprint(sprintId);
  return true;
}
