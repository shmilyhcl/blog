/**
 * Pure sprint-selection helpers shared by the card dropdown and the
 * new-card default rule — kept free of React so they stay unit-testable.
 */
import type { Sprint } from '../../types';

/**
 * New-card sprint default: an explicit sidebar filter selection wins,
 * otherwise the board's enabled (active) sprint, otherwise Backlog.
 */
export function pickDefaultSprintId(selected: string | null, sprints: Sprint[]): string | undefined {
  if (selected) return selected;
  return sprints.find(s => s.status === 'active')?.id;
}

/** Dropdown ordering: enabled sprint first, completed last, rest in list order. */
export function orderSprintsForSelect(sprints: Sprint[]): Sprint[] {
  return [...sprints].sort((a, b) => {
    const rank = (s: Sprint) => (s.status === 'active' ? 0 : s.status === 'completed' ? 2 : 1);
    return rank(a) - rank(b);
  });
}

/** Option label with an enabled marker, shared by card and modal dropdowns. */
export function sprintOptionLabel(s: Sprint): string {
  return `${s.status === 'active' ? '● ' : ''}${s.title || '未命名'}`;
}
