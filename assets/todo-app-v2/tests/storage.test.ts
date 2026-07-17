import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getItem, setItem } from '../src/utils/storage';

describe('storage utils', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('getItem', () => {
    it('returns fallback when key does not exist', () => {
      expect(getItem('missing', 'default')).toBe('default');
    });

    it('returns parsed value when key exists', () => {
      localStorage.setItem('key', JSON.stringify({ a: 1 }));
      expect(getItem('key', null)).toEqual({ a: 1 });
    });

    it('returns fallback when stored value is invalid JSON', () => {
      localStorage.setItem('bad', 'not-json{');
      expect(getItem('bad', 42)).toBe(42);
    });
  });

  describe('setItem', () => {
    it('stores JSON-serialized value', () => {
      setItem('test', [1, 2, 3]);
      expect(localStorage.getItem('test')).toBe('[1,2,3]');
    });

    it('handles localStorage errors gracefully', () => {
      const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota exceeded');
      });
      expect(() => setItem('x', 'y')).not.toThrow();
      spy.mockRestore();
    });
  });
});
