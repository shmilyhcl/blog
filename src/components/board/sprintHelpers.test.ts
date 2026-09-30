import { describe, it, expect } from 'vitest';
import { pickDefaultSprintId, orderSprintsForSelect, sprintOptionLabel } from './sprintHelpers';
import type { Sprint } from '../../types';

const sprint = (id: string, status: Sprint['status'], title = id, sort_index = 0): Sprint => ({
  id, board_id: 'b1', title, start_date: null, end_date: null, goal: null,
  status, sort_index, created_at: '', updated_at: '',
});

describe('pickDefaultSprintId — 新卡默认迭代', () => {
  it('侧栏筛选选中优先，即使存在 active 迭代', () => {
    const sprints = [sprint('w1', 'active'), sprint('w2', 'planned')];
    expect(pickDefaultSprintId('w2', sprints)).toBe('w2');
  });

  it('未筛选时兜底到启用（active）迭代', () => {
    const sprints = [sprint('w1', 'planned'), sprint('w2', 'active'), sprint('w3', 'completed')];
    expect(pickDefaultSprintId(null, sprints)).toBe('w2');
  });

  it('无 active 时返回 undefined（留 Backlog）', () => {
    const sprints = [sprint('w1', 'planned'), sprint('w2', 'completed')];
    expect(pickDefaultSprintId(null, sprints)).toBeUndefined();
  });

  it('空迭代列表返回 undefined', () => {
    expect(pickDefaultSprintId(null, [])).toBeUndefined();
  });
});

describe('orderSprintsForSelect — 下拉排序', () => {
  it('active 置顶、completed 沉底，其余保持原顺序', () => {
    const sprints = [
      sprint('planned1', 'planned'),
      sprint('done1', 'completed'),
      sprint('active1', 'active'),
      sprint('planned2', 'planned'),
    ];
    expect(orderSprintsForSelect(sprints).map(s => s.id))
      .toEqual(['active1', 'planned1', 'planned2', 'done1']);
  });

  it('不修改原数组', () => {
    const sprints = [sprint('done1', 'completed'), sprint('active1', 'active')];
    orderSprintsForSelect(sprints);
    expect(sprints.map(s => s.id)).toEqual(['done1', 'active1']);
  });
});

describe('sprintOptionLabel — 选项文案', () => {
  it('active 带 ● 前缀，其余原样，空标题兜底「未命名」', () => {
    expect(sprintOptionLabel(sprint('w1', 'active', 'W1'))).toBe('● W1');
    expect(sprintOptionLabel(sprint('w2', 'planned', 'W2'))).toBe('W2');
    expect(sprintOptionLabel(sprint('w3', 'planned', ''))).toBe('未命名');
  });
});
