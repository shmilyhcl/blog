import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTodos } from '../src/hooks/useTodos';

describe('useTodos', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('starts with empty todos', () => {
    const { result } = renderHook(() => useTodos());
    expect(result.current.todos).toEqual([]);
    expect(result.current.counts.all).toBe(0);
  });

  it('adds a todo', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo('Buy milk'));
    expect(result.current.todos).toHaveLength(1);
    expect(result.current.todos[0].text).toBe('Buy milk');
    expect(result.current.todos[0].completed).toBe(false);
  });

  it('does not add empty todos', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo(''));
    act(() => result.current.addTodo('   '));
    expect(result.current.todos).toHaveLength(0);
  });

  it('toggles a todo', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo('Task 1'));
    const id = result.current.todos[0].id;

    act(() => result.current.toggleTodo(id));
    expect(result.current.todos[0].completed).toBe(true);

    act(() => result.current.toggleTodo(id));
    expect(result.current.todos[0].completed).toBe(false);
  });

  it('deletes a todo', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo('Task 1'));
    act(() => result.current.addTodo('Task 2'));
    const id = result.current.todos[0].id;

    act(() => result.current.deleteTodo(id));
    expect(result.current.todos).toHaveLength(1);
    // addTodo prepends, so todos[0] was "Task 2"; after deleting it, "Task 1" remains
    expect(result.current.todos[0].text).toBe('Task 1');
  });

  it('filters todos correctly', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo('Active'));
    act(() => result.current.addTodo('Done'));
    act(() => result.current.toggleTodo(result.current.todos[0].id)); // mark "Done" as completed

    // Default: all
    expect(result.current.todos).toHaveLength(2);

    act(() => result.current.setFilter('active'));
    expect(result.current.todos).toHaveLength(1);
    expect(result.current.todos[0].text).toBe('Active');

    act(() => result.current.setFilter('completed'));
    expect(result.current.todos).toHaveLength(1);
    expect(result.current.todos[0].text).toBe('Done');
  });

  it('clears completed todos', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo('A'));
    act(() => result.current.addTodo('B'));
    act(() => result.current.toggleTodo(result.current.todos[0].id));

    act(() => result.current.clearCompleted());
    expect(result.current.todos).toHaveLength(1);
    expect(result.current.todos[0].completed).toBe(false);
  });

  it('persists todos to localStorage', () => {
    const { result } = renderHook(() => useTodos());
    act(() => result.current.addTodo('Persisted'));

    const stored = JSON.parse(localStorage.getItem('todo-app-v2:todos') || '[]');
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('Persisted');
  });
});
