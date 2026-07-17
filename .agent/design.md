# Todo App V2 — Technical Design

## 1. Project Overview
A responsive Todo application built with React + TypeScript + Vite, supporting add/delete/complete/filter operations with localStorage persistence.

## 2. Technology Stack
- **Framework**: React 18 + TypeScript 5
- **Build Tool**: Vite 5
- **Testing**: Vitest + @testing-library/react + jsdom
- **Styling**: CSS Modules (scoped, no extra deps)
- **State**: React hooks (useState, useMemo, useCallback)
- **Persistence**: localStorage with typed wrapper

## 3. File Structure
```
assets/todo-app-v2/
├── index.html
├── package.json
├── tsconfig.json
├── tsconfig.node.json
├── vite.config.ts
├── vitest.config.ts
├── src/
│   ├── main.tsx                 # App entry
│   ├── App.tsx                  # Root component
│   ├── App.css                  # Global styles
│   ├── index.css                # Reset/base styles
│   ├── vite-env.d.ts            # Vite type declarations
│   ├── types/
│   │   └── todo.ts              # Todo & Filter types
│   ├── hooks/
│   │   ├── useTodos.ts          # Core todo state + CRUD
│   │   └── useLocalStorage.ts   # Generic localStorage hook
│   ├── components/
│   │   ├── TodoInput.tsx        # Add todo form
│   │   ├── TodoList.tsx         # List container
│   │   ├── TodoItem.tsx         # Single todo row
│   │   └── FilterBar.tsx        # All/Active/Completed tabs
│   └── utils/
│       └── storage.ts           # Typed localStorage helpers
└── tests/
    ├── useTodos.test.ts         # Hook unit tests
    ├── TodoItem.test.tsx        # Component render tests
    └── storage.test.ts          # Storage util tests
```

## 4. Module Dependencies
```
App.tsx
 ├── useTodos (hook) ── useLocalStorage ── storage utils
 ├── TodoInput (receives onAdd callback)
 ├── FilterBar (receives filter + onFilterChange)
 └── TodoList
      └── TodoItem (receives todo, onToggle, onDelete)

types/todo.ts ← imported by all modules
```

Communication: one-way data flow, callbacks up, props down. No global state library needed for this scope.

## 5. Implementation Steps

### Step 1 — Scaffold & Config (Iteration 1)
- `npm create vite@latest . -- --template react-ts`
- Install deps: `vitest @testing-library/react @testing-library/jest-dom jsdom`
- Configure `vite.config.ts` (minify: esbuild, sourcemap: false)
- Configure `vitest.config.ts` (jsdom env, setup files)
- **Acceptance**: `npm install` succeeds, `npm run dev` shows Vite welcome page

### Step 2 — Core Logic (Iteration 2)
- Define `Todo` interface (id, text, completed, createdAt)
- Define `FilterType` ('all' | 'active' | 'completed')
- Implement `storage.ts` (getItem/setItem with try-catch + JSON parse)
- Implement `useLocalStorage` hook
- Implement `useTodos` hook (add/toggle/delete/filter, localStorage sync)
- **Acceptance**: `npx tsc --noEmit` passes, hook tests pass

### Step 3 — Components (Iteration 3)
- `TodoInput`: form with controlled input, submit handler
- `TodoItem`: checkbox + text + delete button
- `TodoList`: map over filtered todos
- `FilterBar`: three filter buttons with active state
- `App.tsx`: compose all components, wire callbacks
- CSS: responsive layout, clean minimal design
- **Acceptance**: `npm run build` succeeds, manual smoke test passes

### Step 4 — Tests & Verification (Iteration 4)
- Write unit tests for storage utils
- Write unit tests for useTodos hook
- Write component tests for TodoItem
- Run `npm test`, `npm run build`, `npx tsc --noEmit`
- **Acceptance**: all checks green

## 6. Key Design Decisions
1. **CSS Modules avoided** for simplicity — plain CSS with BEM-like naming keeps deps minimal
2. **useLocalStorage generic hook** — reusable, typed, handles SSR-safe checks
3. **Filter is UI state only** — not persisted, resets on reload (expected UX)
4. **ID generation**: `Date.now()` + counter (no crypto.randomUUID needed for todos)
5. **Error handling**: localStorage wrapped in try-catch, falls back to in-memory
