import { describe, it, expect } from 'vitest';
import { cosineSimilarity, normalizeVector, euclideanDistance } from '../rag/utils';

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors', () => {
    const a = [1, 2, 3];
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 10);
  });

  it('returns 0 for orthogonal vectors', () => {
    const a = [1, 0, 0];
    const b = [0, 1, 0];
    expect(cosineSimilarity(a, b)).toBeCloseTo(0, 10);
  });

  it('returns -1 for opposite vectors', () => {
    const a = [1, 0, 0];
    const b = [-1, 0, 0];
    expect(cosineSimilarity(a, b)).toBeCloseTo(-1, 10);
  });

  it('handles zero vectors', () => {
    const a = [0, 0, 0];
    const b = [1, 2, 3];
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it('throws on dimension mismatch', () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow('Vector dimension mismatch');
  });

  it('works with high-dimensional vectors', () => {
    const a = Array.from({ length: 1536 }, (_, i) => Math.sin(i * 0.01));
    const b = Array.from({ length: 1536 }, (_, i) => Math.cos(i * 0.01));
    const result = cosineSimilarity(a, b);
    expect(result).toBeGreaterThanOrEqual(-1);
    expect(result).toBeLessThanOrEqual(1);
  });
});

describe('normalizeVector', () => {
  it('normalizes to unit length', () => {
    const v = [3, 4];
    const n = normalizeVector(v);
    const norm = Math.sqrt(n.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 10);
  });

  it('handles zero vector', () => {
    const v = [0, 0, 0];
    const n = normalizeVector(v);
    expect(n).toEqual([0, 0, 0]);
  });
});

describe('euclideanDistance', () => {
  it('returns 0 for identical vectors', () => {
    expect(euclideanDistance([1, 2], [1, 2])).toBeCloseTo(0, 10);
  });

  it('computes correct distance', () => {
    // sqrt((3-0)^2 + (4-0)^2) = sqrt(9+16) = 5
    expect(euclideanDistance([0, 0], [3, 4])).toBeCloseTo(5, 10);
  });

  it('throws on dimension mismatch', () => {
    expect(() => euclideanDistance([1], [1, 2])).toThrow('Vector dimension mismatch');
  });
});
