import React, { useState, useCallback } from 'react';
import { useTasks } from './hooks/useTasks';
import type { TaskWithCategory, CreateTaskInput } from './types';
import Header from './components/Header';
import KanbanBoard from './components/KanbanBoard';
import TaskForm from './components/TaskForm';
import './App.css';

const App: React.FC = () => {
  const {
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
    refreshTasks,
  } = useTasks();

  const [showForm, setShowForm] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskWithCategory | null>(null);

  const handleAddTask = useCallback(() => {
    setEditingTask(null);
    setShowForm(true);
  }, []);

  const handleEditTask = useCallback((task: TaskWithCategory) => {
    setEditingTask(task);
    setShowForm(true);
  }, []);

  const handleDeleteTask = useCallback(async (id: number) => {
    if (window.confirm('确定要删除这个任务吗？')) {
      try {
        await removeTask(id);
      } catch (err) {
        console.error('Failed to delete task:', err);
        alert('删除失败，请重试');
      }
    }
  }, [removeTask]);

  const handleFormSubmit = useCallback(async (input: CreateTaskInput) => {
    await addTask(input);
  }, [addTask]);

  const handleFormUpdate = useCallback(async (id: number, input: Partial<CreateTaskInput>) => {
    await editTask(id, input);
  }, [editTask]);

  const handleCloseForm = useCallback(() => {
    setShowForm(false);
    setEditingTask(null);
  }, []);

  if (loading) {
    return (
      <div className="app-container">
        <div className="loading-state">加载中...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="app-container">
        <div className="error-state">
          <p>⚠️ 加载失败: {error}</p>
          <button onClick={refreshTasks}>重试</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-container">
      <Header onAddTask={handleAddTask} taskCount={tasks.length} />
      <KanbanBoard
        getTasksByStatus={getTasksByStatus}
        isOverdue={isOverdue}
        onMoveTask={moveTask}
        onEditTask={handleEditTask}
        onDeleteTask={handleDeleteTask}
      />
      {showForm && (
        <TaskForm
          categories={categories}
          initialTask={editingTask}
          onSubmit={handleFormSubmit}
          onUpdate={handleFormUpdate}
          onClose={handleCloseForm}
        />
      )}
    </div>
  );
};

export default App;
