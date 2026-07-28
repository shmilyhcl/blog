---
title: "Mastering React Hooks"
date: "2024-02-20"
tags: ["React", "TypeScript", "Hooks"]
excerpt: "A deep dive into React Hooks — useState, useEffect, useCallback, useMemo, and custom hooks with real-world examples."
---

# Mastering React Hooks

React Hooks revolutionized how we write components. Let's explore the most important ones.

## useState

The most basic hook for managing state:

```tsx
function Counter() {
  const [count, setCount] = useState(0);

  return (
    <div>
      <p>Count: {count}</p>
      <button onClick={() => setCount(c => c + 1)}>
        Increment
      </button>
    </div>
  );
}
```

## useEffect

For side effects like data fetching or subscriptions:

```tsx
useEffect(() => {
  const subscription = api.subscribe(handleUpdate);
  return () => subscription.unsubscribe();
}, [handleUpdate]);
```

> **Pro tip:** Always clean up subscriptions in the return function to avoid memory leaks.

## useCallback & useMemo

These hooks help optimize performance by memoizing functions and values:

```tsx
const handleClick = useCallback(() => {
  console.log('Clicked!', count);
}, [count]);

const expensiveValue = useMemo(() => {
  return computeExpensiveValue(data);
}, [data]);
```

## Custom Hooks

Create reusable logic with custom hooks:

```tsx
function useLocalStorage<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) : initialValue;
  });

  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);

  return [value, setValue] as const;
}
```

## Key Takeaways

1. Hooks must be called at the top level
2. Only call hooks from React functions
3. Custom hooks start with `use`
4. Use the dependency array wisely
