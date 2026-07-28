import { useState, useEffect, useCallback } from 'react';
import type { TaskWithCategory, Category, TaskStatus, CreateTaskInput, UpdateTaskInput } from '../types';
import * as api from '../api/client';

export function useTasks() {
  const [tasks, setTasks] = useState<TaskWithCategory[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await api.fetchTasks();
      setTasks(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tasks');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCategories = useCallback(async () => {
    try {
      const data = await api.fetchCategories();
      setCategories(data);
    } catch (err) {
      console.error('Failed to load categories:', err);
    }
  }, []);

  useEffect(() => {
    loadTasks();
    loadCategories();
  }, [loadTasks, loadCategories]);

  const addTask = useCallback(async (input: CreateTaskInput) => {
    try {
      const task = await api.createTask(input);
      setTasks(prev => [...prev, task]);
      return task;
    } catch (err) {
      throw err instanceof Error ? err : new Error('Failed to create task');
    }
  }, []);

  const editTask = useCallback(async (id: number, input: UpdateTaskInput) => {
    try {
      const updated = await api.updateTask(id, input);
      setTasks(prev => prev.map(t => (t.id === id ? updated : t)));
      return updated;
    } catch (err) {
      throw err instanceof Error ? err : new Error('Failed to update task');
    }
  }, []);

  const removeTask = useCallback(async (id: number) => {
    try {
      await api.deleteTask(id);
      setTasks(prev => prev.filter(t => t.id !== id));
    } catch (err) {
      throw err instanceof Error ? err : new Error('Failed to delete task');
    }
  }, []);

  const moveTask = useCallback(async (id: number, newStatus: TaskStatus, newPosition: number) => {
    try {
      const updated = await api.updateTask(id, { status: newStatus, position: newPosition });
      setTasks(prev => prev.map(t => (t.id === id ? updated : t)));
      return updated;
    } catch (err) {
      throw err instanceof Error ? err : new Error('Failed to move task');
    }
  }, []);

  const isOverdue = useCallback((task: TaskWithCategory): boolean => {
    if (!task.due_date || task.status === 'done') return false;
    const today = new Date().toISOString().split('T')[0];
    return task.due_date < today;
  }, []);

  const getTasksByStatus = useCallback(
    (status: TaskStatus) => {
      return tasks
        .filter(t => t.status === status)
        .sort((a, b) => a.position - b.position);
    },
    [tasks]
  );

  return {
    tasks,
    categories,
    loading,
    error,
    addTask,
    editTask,
    removeTask,
    moveTask,
    isOverdue,
    getTasksByStatus,
    refreshTasks: loadTasks,
    refreshCategories: loadCategories,
  };
}
