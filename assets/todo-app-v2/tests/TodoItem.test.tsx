import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TodoItem } from '../src/components/TodoItem';
import type { Todo } from '../src/types/todo';

const makeTodo = (overrides?: Partial<Todo>): Todo => ({
  id: '1',
  text: 'Test todo',
  completed: false,
  createdAt: Date.now(),
  ...overrides,
});

describe('TodoItem', () => {
  it('renders todo text', () => {
    render(<TodoItem todo={makeTodo({ text: 'Buy groceries' })} onToggle={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByText('Buy groceries')).toBeInTheDocument();
  });

  it('applies completed styling', () => {
    const { container } = render(
      <TodoItem todo={makeTodo({ completed: true })} onToggle={vi.fn()} onDelete={vi.fn()} />
    );
    expect(container.querySelector('.todo-item--completed')).toBeInTheDocument();
  });

  it('calls onToggle when checkbox changes', () => {
    const onToggle = vi.fn();
    render(<TodoItem todo={makeTodo()} onToggle={onToggle} onDelete={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onToggle).toHaveBeenCalledWith('1');
  });

  it('calls onDelete when delete button clicked', () => {
    const onDelete = vi.fn();
    render(<TodoItem todo={makeTodo()} onToggle={vi.fn()} onDelete={onDelete} />);
    fireEvent.click(screen.getByLabelText(/Delete/));
    expect(onDelete).toHaveBeenCalledWith('1');
  });
});
