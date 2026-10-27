import { describe, it, expect } from 'vitest';
import { buildContinuityBlock } from './story';

type Entry = { number: number; title: string; recap?: string; foreshadowing?: string[] };

function ledger(entries: Entry[]): Map<number, Entry> {
  return new Map(entries.map(e => [e.number, e]));
}

describe('buildContinuityBlock', () => {
  it('returns empty for an empty ledger or same-chapter entries', () => {
    expect(buildContinuityBlock(new Map(), 1)).toBe('');
    expect(buildContinuityBlock(ledger([{ number: 3, title: 'x', recap: 'r' }]), 3)).toBe('');
  });

  it('injects only the last 3 chapter recaps', () => {
    const block = buildContinuityBlock(ledger([
      { number: 1, title: 'a', recap: '第一章概括' },
      { number: 2, title: 'b', recap: '第二章概括' },
      { number: 3, title: 'c', recap: '第三章概括' },
      { number: 4, title: 'd', recap: '第四章概括' },
      { number: 5, title: 'e' },
    ]), 5);
    expect(block).toContain('前情摘要');
    expect(block).toContain('第二章概括');
    expect(block).toContain('第四章概括');
    expect(block).not.toContain('第一章概括'); // 只保留最近 3 章
  });

  it('accumulates foreshadowing from all earlier chapters, capped at 10', () => {
    const block = buildContinuityBlock(ledger([
      ...Array.from({ length: 4 }, (_, i) => ({
        number: i + 1,
        title: `c${i}`,
        recap: `概括${i}`,
        foreshadowing: [`伏笔${i}a`, `伏笔${i}b`, `伏笔${i}c`],
      })),
    ]), 5);
    expect(block).toContain('未回收伏笔');
    // 4 chapters × 3 items = 12 → newest-first cap 10 drops the two oldest
    expect(block).toContain('伏笔3c');
    expect(block).toContain('伏笔0a');
    expect(block).not.toContain('伏笔0b');
    expect(block).not.toContain('伏笔0c');
  });

  it('omits the recap section when chapters carry only foreshadowing', () => {
    const block = buildContinuityBlock(ledger([
      { number: 1, title: 'a', foreshadowing: ['神秘信件'] },
    ]), 2);
    expect(block).toContain('神秘信件');
    expect(block).not.toContain('前情摘要');
  });
});
