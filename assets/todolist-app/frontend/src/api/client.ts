import type { TaskWithCategory, Category, CreateTaskInput, UpdateTaskInput } from '../types';

const BASE_URL = '/api';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE_URL}${url}`, {
    headers: {
      'Content-Type': 'application/json',
    },
    ...options,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${response.status}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json();
}

// Task API
export async function fetchTasks(): Promise<TaskWithCategory[]> {
  return request<TaskWithCategory[]>('/tasks');
}

export async function createTask(input: CreateTaskInput): Promise<TaskWithCategory> {
  return request<TaskWithCategory>('/tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateTask(id: number, input: UpdateTaskInput): Promise<TaskWithCategory> {
  return request<TaskWithCategory>(`/tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteTask(id: number): Promise<void> {
  return request<void>(`/tasks/${id}`, { method: 'DELETE' });
}

// Category API
export async function fetchCategories(): Promise<Category[]> {
  return request<Category[]>('/categories');
}

export async function createCategory(name: string, color: string): Promise<Category> {
  return request<Category>('/categories', {
    method: 'POST',
    body: JSON.stringify({ name, color }),
  });
}

export async function deleteCategory(id: number): Promise<void> {
  return request<void>(`/categories/${id}`, { method: 'DELETE' });
}
