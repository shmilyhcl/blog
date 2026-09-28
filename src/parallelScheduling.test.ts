import { describe, it, expect } from 'vitest';
import { selectNonOverlappingBatch } from './agentRunner';
import type { SubTask } from './types';

function task(id: string, files?: string[]): SubTask {
  return {
    id, runId: 'r', title: id, description: '', status: 'pending',
    files, orderIndex: 0, createdAt: '', updatedAt: '',
  };
}

describe('selectNonOverlappingBatch (parallel file-overlap mutex)', () => {
  it('keeps disjoint-file tasks in the same batch', () => {
    const { batch, deferred } = selectNonOverlappingBatch(
      [task('a', ['src/a.ts']), task('b', ['src/b.ts']), task('c', ['src/c.ts'])],
      3
    );
    expect(batch.map(t => t.id)).toEqual(['a', 'b', 'c']);
    expect(deferred).toHaveLength(0);
  });

  it('defers a task whose files overlap a batch member', () => {
    const { batch, deferred } = selectNonOverlappingBatch(
      [task('a', ['src/shared.ts']), task('b', ['src/other.ts']), task('c', ['src/shared.ts'])],
      3
    );
    expect(batch.map(t => t.id)).toEqual(['a', 'b']);
    expect(deferred.map(t => t.id)).toEqual(['c']);
  });

  it('runs a wildcard task (no declared files) alone', () => {
    const { batch, deferred } = selectNonOverlappingBatch(
      [task('wild'), task('a', ['src/a.ts'])],
      3
    );
    expect(batch.map(t => t.id)).toEqual(['wild']);
    expect(deferred.map(t => t.id)).toEqual(['a']);
  });

  it('defers a wildcard alone without blocking later disjoint tasks', () => {
    const { batch, deferred } = selectNonOverlappingBatch(
      [task('a', ['src/a.ts']), task('wild'), task('b', ['src/b.ts'])],
      3
    );
    // The wildcard runs alone in a LATER round; b is disjoint from a and safe now.
    expect(batch.map(t => t.id)).toEqual(['a', 'b']);
    expect(deferred.map(t => t.id)).toEqual(['wild']);
  });

  it('respects the maxParallel cap', () => {
    const { batch, deferred } = selectNonOverlappingBatch(
      [task('a', ['1.ts']), task('b', ['2.ts']), task('c', ['3.ts']), task('d', ['4.ts'])],
      2
    );
    expect(batch.map(t => t.id)).toEqual(['a', 'b']);
    // Beyond-cap tasks are simply not selected this round (not conflict-deferred).
    expect(deferred).toHaveLength(0);
  });

  it('always includes the first ready task (no empty-batch stall)', () => {
    const { batch } = selectNonOverlappingBatch([task('only', ['x.ts'])], 3);
    expect(batch.map(t => t.id)).toEqual(['only']);
  });

  it('treats file paths case-insensitively', () => {
    const { batch, deferred } = selectNonOverlappingBatch(
      [task('a', ['SRC/A.ts']), task('b', ['src/a.ts'])],
      2
    );
    expect(batch.map(t => t.id)).toEqual(['a']);
    expect(deferred.map(t => t.id)).toEqual(['b']);
  });
});
