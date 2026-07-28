import React from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
  type DragOverEvent,
} from '@dnd-kit/core';
import type { TaskWithCategory, TaskStatus } from '../types';
import KanbanColumn from './KanbanColumn';
import '../styles/KanbanBoard.css';

const COLUMNS: TaskStatus[] = ['todo', 'in_progress', 'done'];

interface KanbanBoardProps {
  getTasksByStatus: (status: TaskStatus) => TaskWithCategory[];
  isOverdue: (task: TaskWithCategory) => boolean;
  onMoveTask: (id: number, status: TaskStatus, position: number) => Promise<unknown>;
  onEditTask: (task: TaskWithCategory) => void;
  onDeleteTask: (id: number) => void;
}

const KanbanBoard: React.FC<KanbanBoardProps> = ({
  getTasksByStatus,
  isOverdue,
  onMoveTask,
  onEditTask,
  onDeleteTask,
}) => {
  const [activeTask, setActiveTask] = React.useState<TaskWithCategory | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const task = active.data.current?.task as TaskWithCategory | undefined;
    if (task) {
      setActiveTask(task);
    }
  };

  const handleDragOver = (_event: DragOverEvent) => {
    // Visual feedback handled by CSS on droppable columns
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveTask(null);

    if (!over) return;

    const draggedTask = active.data.current?.task as TaskWithCategory | undefined;
    if (!draggedTask) return;

    // Determine target status
    let targetStatus: TaskStatus;
    const overId = over.id;

    if (COLUMNS.includes(overId as TaskStatus)) {
      // Dropped on a column
      targetStatus = overId as TaskStatus;
    } else {
      // Dropped on another task — use that task's status
      const overTask = over.data.current?.task as TaskWithCategory | undefined;
      if (overTask) {
        targetStatus = overTask.status;
      } else {
        return;
      }
    }

    // Calculate new position
    const columnTasks = getTasksByStatus(targetStatus);
    let newPosition: number;

    if (columnTasks.length === 0) {
      newPosition = 1024;
    } else {
      // Find the index of the task we're dropping near
      const overTaskIndex = columnTasks.findIndex(t => t.id === over.id);
      if (overTaskIndex === -1) {
        // Place at end
        const lastPos = columnTasks[columnTasks.length - 1].position;
        newPosition = lastPos + 1024;
      } else if (overTaskIndex === 0) {
        // Place before first
        const firstPos = columnTasks[0].position;
        newPosition = firstPos / 2;
      } else {
        // Place between two tasks
        const before = columnTasks[overTaskIndex - 1].position;
        const after = columnTasks[overTaskIndex].position;
        newPosition = (before + after) / 2;
      }
    }

    // Only update if something changed
    if (draggedTask.status !== targetStatus || draggedTask.position !== newPosition) {
      try {
        await onMoveTask(draggedTask.id, targetStatus, newPosition);
      } catch (err) {
        console.error('Failed to move task:', err);
      }
    }
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
    >
      <div className="kanban-board">
        {COLUMNS.map(status => (
          <KanbanColumn
            key={status}
            status={status}
            tasks={getTasksByStatus(status)}
            isOverdue={isOverdue}
            onEditTask={onEditTask}
            onDeleteTask={onDeleteTask}
          />
        ))}
      </div>
      <DragOverlay>
        {activeTask ? (
          <div className="drag-overlay-card">
            <h4>{activeTask.title}</h4>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
};

export default KanbanBoard;
