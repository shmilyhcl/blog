import React, { useState, useEffect } from 'react';
import type { TaskWithCategory, Category, TaskStatus, CreateTaskInput } from '../types';
import '../styles/TaskForm.css';

interface TaskFormProps {
  categories: Category[];
  initialTask?: TaskWithCategory | null;
  onSubmit: (input: CreateTaskInput) => Promise<void>;
  onUpdate?: (id: number, input: Partial<CreateTaskInput>) => Promise<void>;
  onClose: () => void;
}

const TaskForm: React.FC<TaskFormProps> = ({
  categories,
  initialTask,
  onSubmit,
  onUpdate,
  onClose,
}) => {
  const [title, setTitle] = useState(initialTask?.title || '');
  const [description, setDescription] = useState(initialTask?.description || '');
  const [status, setStatus] = useState<TaskStatus>(initialTask?.status || 'todo');
  const [priority, setPriority] = useState<1 | 2 | 3>(initialTask?.priority || 1);
  const [categoryId, setCategoryId] = useState<number | null>(initialTask?.category_id || null);
  const [dueDate, setDueDate] = useState(initialTask?.due_date || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!title.trim()) {
      setError('请输入任务标题');
      return;
    }

    setSubmitting(true);
    try {
      const input: CreateTaskInput = {
        title: title.trim(),
        description: description.trim(),
        status,
        priority,
        category_id: categoryId,
        due_date: dueDate || null,
      };

      if (initialTask && onUpdate) {
        await onUpdate(initialTask.id, input);
      } else {
        await onSubmit(input);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const isEditing = !!initialTask;

  return (
    <div className="task-form-overlay" onClick={onClose}>
      <div className="task-form-modal" onClick={e => e.stopPropagation()}>
        <div className="form-header">
          <h2>{isEditing ? '编辑任务' : '新建任务'}</h2>
          <button className="close-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor="task-title">标题 *</label>
            <input
              id="task-title"
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="输入任务标题..."
              autoFocus
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="task-description">描述</label>
            <textarea
              id="task-description"
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="输入任务描述..."
              rows={3}
            />
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="task-status">状态</label>
              <select
                id="task-status"
                value={status}
                onChange={e => setStatus(e.target.value as TaskStatus)}
              >
                <option value="todo">待办</option>
                <option value="in_progress">进行中</option>
                <option value="done">已完成</option>
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="task-priority">优先级</label>
              <select
                id="task-priority"
                value={priority}
                onChange={e => setPriority(Number(e.target.value) as 1 | 2 | 3)}
              >
                <option value={1}>低</option>
                <option value={2}>中</option>
                <option value={3}>高</option>
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="task-category">分类</label>
              <select
                id="task-category"
                value={categoryId ?? ''}
                onChange={e => setCategoryId(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">无分类</option>
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="task-due-date">截止日期</label>
              <input
                id="task-due-date"
                type="date"
                value={dueDate}
                onChange={e => setDueDate(e.target.value)}
              />
            </div>
          </div>

          {error && <div className="form-error">{error}</div>}

          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? '保存中...' : isEditing ? '保存修改' : '创建任务'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default TaskForm;
