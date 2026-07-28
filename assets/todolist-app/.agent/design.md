# TodoList Kanban App — Architecture Design

## 1. Project Overview
A full-stack TodoList application with a Kanban board view, supporting drag-and-drop task management, category labels with color coding, priority levels, due date tracking with overdue highlighting, and category management — all backed by a local SQLite database.

## 2. Tech Stack
| Layer      | Technology                          | Purpose                              |
|------------|-------------------------------------|--------------------------------------|
| Frontend   | React 18 + TypeScript + Vite        | UI framework & build tool            |
| DnD        | @dnd-kit/core + @dnd-kit/sortable   | Accessible drag-and-drop             |
| Styling    | CSS Modules                         | Scoped styles, responsive layout     |
| HTTP       | fetch (native)                      | API calls to backend                 |
| Backend    | Express + TypeScript                | REST API server                      |
| Database   | better-sqlite3                      | Local SQLite storage (sync API)      |
| Utils      | cors, dotenv, concurrently          | Cross-origin, env config, parallel dev |

## 3. File Structure
```
assets/todolist-app/
├── .agent/design.md              # This file
├── package.json                  # Root scripts (dev, build, install)
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts              # Express app entry, middleware setup
│   │   ├── database.ts           # SQLite init, schema creation
│   │   ├── routes/
│   │   │   ├── tasks.ts          # CRUD routes for tasks
│   │   │   └── categories.ts     # CRUD routes for categories
│   │   └── types.ts              # Shared TypeScript interfaces
├── frontend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.node.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── src/
│   │   ├── main.tsx              # React entry point
│   │   ├── App.tsx               # Root component
│   │   ├── App.css               # Global styles
│   │   ├── api/
│   │   │   └── client.ts         # API client (fetch wrapper)
│   │   ├── types/
│   │   │   └── index.ts          # TypeScript interfaces (shared)
│   │   ├── hooks/
│   │   │   └── useTasks.ts       # Task state management hook
│   │   ├── components/
│   │   │   ├── KanbanBoard.tsx   # Board with 3 columns
│   │   │   ├── KanbanColumn.tsx  # Single column container
│   │   │   ├── TaskCard.tsx      # Draggable task card
│   │   │   ├── TaskForm.tsx      # Create/edit task modal
│   │   │   ├── CategoryBadge.tsx # Colored category label
│   │   │   └── Header.tsx        # App header with add button
│   │   └── styles/
│   │       ├── KanbanBoard.css
│   │       ├── TaskCard.css
│   │       ├── TaskForm.css
│   │       └── CategoryBadge.css
```

## 4. Module Dependencies & Communication
```
┌─────────────────────────────────────────────┐
│  Frontend (React + Vite)                    │
│  ┌─────────┐  ┌──────────┐  ┌───────────┐  │
│  │ Header   │──│KanbanBoard│──│ TaskForm  │  │
│  └─────────┘  └────┬─────┘  └───────────┘  │
│                     │                        │
│              ┌──────┴──────┐                │
│              │ KanbanColumn│                │
│              │  ┌────────┐ │                │
│              │  │TaskCard│ │                │
│              │  └────────┘ │                │
│              └─────────────┘                │
│                     │                        │
│              ┌──────┴──────┐                │
│              │  useTasks   │ (state + DnD)  │
│              └──────┬──────┘                │
│                     │                        │
│              ┌──────┴──────┐                │
│              │  API Client │ (fetch)        │
│              └──────┬──────┘                │
└─────────────────────┼───────────────────────┘
                      │ HTTP (REST JSON)
┌─────────────────────┼───────────────────────┐
│  Backend (Express)  │                        │
│              ┌──────┴──────┐                │
│              │   Routes    │                │
│              │ tasks / cats│                │
│              └──────┬──────┘                │
│                     │                        │
│              ┌──────┴──────┐                │
│              │  database   │ (better-sqlite3│
│              └─────────────┘                │
└─────────────────────────────────────────────┘
```

**Data Flow:**
- Frontend `useTasks` hook manages state, calls API client
- API client makes fetch requests to Express routes
- Express routes use better-sqlite3 (synchronous API) to query SQLite
- DnD events in KanbanBoard trigger PATCH `/api/tasks/:id` to update status

## 5. Database Schema
```sql
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#6b7280',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','in_progress','done')),
  priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 1 AND 3),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  due_date TEXT,
  position REAL NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Seed default categories
INSERT INTO categories (name, color) VALUES ('Work', '#3b82f6');
INSERT INTO categories (name, color) VALUES ('Personal', '#10b981');
INSERT INTO categories (name, color) VALUES ('Urgent', '#ef4444');
```

## 6. API Endpoints
| Method | Path                    | Description                |
|--------|-------------------------|----------------------------|
| GET    | /api/tasks              | List all tasks (ordered)   |
| POST   | /api/tasks              | Create a task              |
| PATCH  | /api/tasks/:id          | Update task fields         |
| DELETE | /api/tasks/:id          | Delete a task              |
| GET    | /api/categories         | List all categories        |
| POST   | /api/categories         | Create a category          |
| DELETE | /api/categories/:id     | Delete a category          |

## 7. Implementation Steps
1. **Project scaffolding** — root + backend + frontend package.json, tsconfigs, vite config
2. **Backend core** — database.ts (schema + seed), index.ts (Express app), types
3. **Backend routes** — tasks CRUD + categories CRUD
4. **Frontend foundation** — main.tsx, App.tsx, types, API client
5. **Frontend components** — KanbanBoard, KanbanColumn, TaskCard (with DnD)
6. **Frontend forms** — TaskForm modal, CategoryBadge, Header
7. **Styling** — CSS modules for all components, responsive design
8. **Integration** — wire DnD to backend, overdue detection, root scripts
9. **Build verification** — `npm run build` for both frontend and backend
