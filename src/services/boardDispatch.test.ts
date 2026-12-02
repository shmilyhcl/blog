import { describe, it, expect } from 'vitest';
import { buildTargetGoal, compressTargetGoalIfNeeded, extractSummary, extractErrorMessage } from './boardDispatch';

describe('buildTargetGoal memory & budget (M-C2/M-C3)', () => {
  it('injects the memory block as stable prefix (before variable description) and task context', () => {
    const goal = buildTargetGoal({
      title: '实现登录',
      description: '登录页',
      agent_role: 'backend',
      memory_block: '【全局记忆 · 用户铁律与偏好】\n不做平台化\n【踩坑账本 · 最近（不要重犯）】\n- WAL 教训',
      task_context: '## 关键决定\n用微信支付',
      git_branch: 'feat/login',
    });
    expect(goal).toContain('【全局记忆 · 用户铁律与偏好】');
    expect(goal).toContain('【任务记忆 · 分支 task-context.md 摘要（前情，勿重复已完成项）】');
    expect(goal).toContain('task-context.md');
    // stable prefix ordering: memory block before the variable description
    expect(goal.indexOf('【全局记忆')).toBeLessThan(goal.indexOf('登录页'));
  });

  it('spills over-budget segments to the caller instead of losing them', () => {
    const spills: Array<{ label: string; content: string }> = [];
    const longDescription = Array.from({ length: 900 }, (_, i) => `line-${i}`).join('\n');
    const goal = buildTargetGoal({
      title: '大需求',
      description: longDescription,
    }, (label, content) => spills.push({ label, content }));
    expect(goal).toContain('超出预算已截断');
    expect(goal.length).toBeLessThan(longDescription.length);
    expect(spills).toHaveLength(1);
    expect(spills[0].label).toBe('需求描述');
    expect(spills[0].content).toContain('line-899'); // nothing silently lost
  });
});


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

describe('pre-dispatch context slimming & compression', () => {
  it('folds completed checklist items and expands only pending ones', () => {
    const goal = buildTargetGoal({
      title: '支付改造',
      description: null,
      checklist: [
        { title: '已完成的表结构设计', done: true },
        { title: '待实现的回调验签', done: false },
      ],
    });
    expect(goal).toContain('已完成 1/2 项');
    expect(goal).not.toContain('已完成的表结构设计');
    expect(goal).toContain('1. 待实现的回调验签');
  });

  it('keeps both head and tail of long task_context instead of dropping latest round', () => {
    const head = '## 需求要点\n核心目标：支付重构';
    const middle = '\n' + '旧过程行\n'.repeat(600);
    const tail = '\n## 第8轮记忆\n最新结论：验签已通过，仅剩退款接口';
    const spills: Array<{ label: string; content: string }> = [];
    const goal = buildTargetGoal({
      title: '支付重构',
      description: null,
      task_context: head + middle + tail,
    }, (label, content) => spills.push({ label, content }));

    expect(goal).toContain('核心目标：支付重构');
    expect(goal).toContain('中间早期轮次记忆已折叠');
    expect(goal).toContain('最新结论：验签已通过，仅剩退款接口');
    expect(spills.some(s => s.label === '任务记忆')).toBe(true);
  });

  it('skips LLM compression when prompt is below threshold', async () => {
    let called = false;
    const res = await compressTargetGoalIfNeeded('短上下文', {
      thresholdChars: 500,
      llmFn: async () => { called = true; return 'x'; },
    });
    expect(called).toBe(false);
    expect(res.compressed).toBe(false);
    expect(res.goal).toBe('短上下文');
  });

  it('compresses long prompts via LLM and falls back safely on error', async () => {
    const longPrompt = 'A'.repeat(1000);
    const ok = await compressTargetGoalIfNeeded(longPrompt, {
      thresholdChars: 200,
      llmFn: async () => '精简后的核心交接摘要',
    });
    expect(ok.compressed).toBe(true);
    expect(ok.goal).toBe('精简后的核心交接摘要');

    const fallback = await compressTargetGoalIfNeeded(longPrompt, {
      thresholdChars: 200,
      llmFn: async () => { throw new Error('429 rate limit'); },
    });
    expect(fallback.compressed).toBe(false);
    expect(fallback.goal).toBe(longPrompt);
  });
});
