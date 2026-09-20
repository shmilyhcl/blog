import { describe, it, expect } from 'vitest';
import { buildTargetGoal, extractSummary, extractErrorMessage } from './boardDispatch';

describe('buildTargetGoal', () => {
  it('joins title and description', () => {
    expect(buildTargetGoal({ title: 'Fix bug', description: 'Details here' }))
      .toBe('Fix bug\n\nDetails here');
  });
  it('handles null description', () => {
    expect(buildTargetGoal({ title: 'Fix bug', description: null })).toBe('Fix bug');
  });
  it('handles empty description', () => {
    expect(buildTargetGoal({ title: 'Fix bug', description: '' })).toBe('Fix bug');
  });
});

describe('extractSummary', () => {
  it('takes last result log, first 200 chars', () => {
    const logs = [
      { sender: 'result', message: 'first' },
      { sender: 'result', message: 'a'.repeat(300) },
    ];
    const out = extractSummary(logs);
    expect(out.length).toBe(200);
    expect(out).toBe('a'.repeat(200));
  });
  it('returns empty if no result logs', () => {
    expect(extractSummary([])).toBe('');
    expect(extractSummary([{ sender: 'system', message: 'init' }])).toBe('');
  });
});

describe('extractErrorMessage', () => {
  it('takes last error/system log', () => {
    const logs = [
      { sender: 'error', message: 'err1' },
      { sender: 'error', message: 'err2' },
    ];
    expect(extractErrorMessage(logs)).toBe('err2');
  });
  it('returns default if no error logs', () => {
    expect(extractErrorMessage([])).toBe('Agent failed without error message');
  });
});
