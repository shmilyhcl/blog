import React from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { TaskWithCategory, TaskStatus } from '../types';
import { STATUS_LABELS } from '../types';
import TaskCard from './TaskCard';
import '../styles/KanbanBoard.css';

interface KanbanColumnProps {
  status: TaskStatus;
  tasks: TaskWithCategory[];
  isOverdue: (task: TaskWithCategory) => boolean;
  onEditTask: (task: TaskWithCategory) => void;
  onDeleteTask: (id: number) => void;
}

const KanbanColumn: React.FC<KanbanColumnProps> = ({
  status,
  tasks,
  isOverdue,
  onEditTask,
  onDeleteTask,
}) => {
  const { setNodeRef, isOver } = useDroppable({ id: status });

  const statusColors: Record<TaskStatus, string> = {
    todo: '#6366f1',
    in_progress: '#f59e0b',
    done: '#10b981',
  };

  return (
    <div className={`kanban-column ${isOver ? 'drag-over' : ''}`}>
      <div className="column-header">
        <span className="column-indicator" style={{ backgroundColor: statusColors[status] }} />
        <h3 className="column-title">{STATUS_LABELS[status]}</h3>
        <span className="column-count">{tasks.length}</span>
      </div>
      <div className="column-body" ref={setNodeRef}>
        <SortableContext items={tasks.map(t => t.id)} strategy={verticalListSortingStrategy}>
          {tasks.map(task => (
            <TaskCard
              key={task.id}
              task={task}
              isOverdue={isOverdue(task)}
              onEdit={onEditTask}
              onDelete={onDeleteTask}
            />
          ))}
        </SortableContext>
        {tasks.length === 0 && (
          <div className="column-empty">拖拽任务到此处</div>
        )}
      </div>
    </div>
  );
};

export default KanbanColumn;
