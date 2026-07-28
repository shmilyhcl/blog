import React from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { TaskWithCategory } from '../types';
import { PRIORITY_LABELS, PRIORITY_COLORS } from '../types';
import CategoryBadge from './CategoryBadge';
import '../styles/TaskCard.css';

interface TaskCardProps {
  task: TaskWithCategory;
  isOverdue: boolean;
  onEdit: (task: TaskWithCategory) => void;
  onDelete: (id: number) => void;
}

const TaskCard: React.FC<TaskCardProps> = ({ task, isOverdue, onEdit, onDelete }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: task.id,
    data: { task },
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const formatDate = (dateStr: string | null): string => {
    if (!dateStr) return '';
    const date = new Date(dateStr + 'T00:00:00');
    return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`task-card ${isOverdue ? 'overdue' : ''} ${isDragging ? 'dragging' : ''}`}
    >
      <div className="task-card-header" {...attributes} {...listeners}>
        <span className="drag-handle" title="拖拽移动">⠿</span>
        <span
          className="priority-dot"
          style={{ backgroundColor: PRIORITY_COLORS[task.priority] }}
          title={`优先级: ${PRIORITY_LABELS[task.priority]}`}
        />
      </div>

      <div className="task-card-body" onClick={() => onEdit(task)}>
        <h4 className="task-title">{task.title}</h4>
        {task.description && (
          <p className="task-description">{task.description}</p>
        )}
      </div>

      <div className="task-card-footer">
        <div className="task-meta">
          <CategoryBadge category={task.category} />
          {task.due_date && (
            <span className={`due-date ${isOverdue ? 'overdue-text' : ''}`}>
              📅 {formatDate(task.due_date)}
            </span>
          )}
        </div>
        <button
          className="delete-btn"
          onClick={(e) => {
            e.stopPropagation();
            onDelete(task.id);
          }}
          title="删除任务"
          aria-label="删除任务"
        >
          ×
        </button>
      </div>
    </div>
  );
};

export default TaskCard;
