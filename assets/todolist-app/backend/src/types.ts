export interface Category {
  id: number;
  name: string;
  color: string;
  created_at: string;
}

export interface Task {
  id: number;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'done';
  priority: 1 | 2 | 3;
  category_id: number | null;
  due_date: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface TaskWithCategory extends Task {
  category: Category | null;
}

export type TaskStatus = Task['status'];

export interface CreateTaskInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: 1 | 2 | 3;
  category_id?: number | null;
  due_date?: string | null;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: 1 | 2 | 3;
  category_id?: number | null;
  due_date?: string | null;
  position?: number;
}

export interface CreateCategoryInput {
  name: string;
  color: string;
}
