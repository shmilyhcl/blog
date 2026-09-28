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
  it('appends checklist and acceptance blocks', () => {
    const goal = buildTargetGoal({
      title: '实现登录', description: null,
      checklist: [{ title: '写路由' }, { title: '写测试' }],
      acceptance: ['支持登录'],
    });
    expect(goal).toContain('【待办清单】');
    expect(goal).toContain('1. 写路由');
    expect(goal).toContain('【验收标准');
    expect(goal).toContain('1. 支持登录');
  });
  it('injects unmet criteria from the previous acceptance round', () => {
    const goal = buildTargetGoal({
      title: '实现登录', description: null,
      acceptance_results: [
        { criterion: '支持登录', passed: true },
        { criterion: '支持登出', passed: false, reason: '未实现' },
      ],
    });
    expect(goal).toContain('【上一轮验收未通过');
    expect(goal).toContain('支持登出（未实现）');
    expect(goal).not.toContain('支持登录');
  });
  it('omits the failed-criteria block when all passed', () => {
    const goal = buildTargetGoal({
      title: '实现登录', description: null,
      acceptance_results: [{ criterion: '支持登录', passed: true }],
    });
    expect(goal).not.toContain('上一轮验收未通过');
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
