/** To-Do list — Agent execution phases per run. */
import { getSetting, setSetting } from '../db/sqlite';

export interface TodoItem {
  id: string; title: string; status: 'pending' | 'in_progress' | 'done' | 'skipped';
}
export interface TodoList { runId: string; items: TodoItem[]; updatedAt: string; }

export function initTodoList(runId: string): TodoList {
  const todo: TodoList = {
    runId,
    items: [
      { id: 'preauth', title: '🛡️ 预授权评审', status: 'in_progress' },
      { id: 'requirements', title: '📋 需求分析', status: 'pending' },
      { id: 'research', title: '🔍 在线调研', status: 'pending' },
      { id: 'design', title: '📐 架构设计', status: 'pending' },
      { id: 'decompose', title: '🧩 任务分解', status: 'pending' },
      { id: 'coding', title: '💻 编码实现', status: 'pending' },
      { id: 'verification', title: '🔬 编译验证', status: 'pending' },
      { id: 'report', title: '📝 验收报告', status: 'pending' },
    ],
    updatedAt: new Date().toISOString(),
  };
  setSetting(`todo_${runId}`, JSON.stringify(todo));
  return todo;
}

export function updateTodoItem(runId: string, itemId: string, status: TodoItem['status']): void {
  const raw = getSetting(`todo_${runId}`, null);
  if (!raw) return;
  try {
    const todo: TodoList = JSON.parse(raw);
    const item = todo.items.find(i => i.id === itemId);
    if (item) { item.status = status; todo.updatedAt = new Date().toISOString(); setSetting(`todo_${runId}`, JSON.stringify(todo)); }
  } catch { /* ignore */ }
}

export function getTodoList(runId: string): TodoList | null {
  const raw = getSetting(`todo_${runId}`, null);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
