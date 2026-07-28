---
title: "TypeScript Tips for React Developers"
date: "2024-03-10"
tags: ["TypeScript", "React", "Tips"]
excerpt: "Practical TypeScript tips that will make your React code safer and more maintainable."
---

# TypeScript Tips for React Developers

TypeScript and React are a perfect match. Here are some practical tips.

## Type Your Props

Always define explicit types for component props:

```tsx
interface ButtonProps {
  variant: "primary" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg";
  children: React.ReactNode;
  onClick?: () => void;
}

function Button({ variant, size = "md", children, onClick }: ButtonProps) {
  return (
    <button className={`btn btn-${variant} btn-${size}`} onClick={onClick}>
      {children}
    </button>
  );
}
```

## Generic Components

Create flexible, reusable components with generics:

```tsx
interface ListProps<T> {
  items: T[];
  renderItem: (item: T) => React.ReactNode;
  keyExtractor: (item: T) => string;
}

function List<T>({ items, renderItem, keyExtractor }: ListProps<T>) {
  return (
    <ul>
      {items.map(item => (
        <li key={keyExtractor(item)}>{renderItem(item)}</li>
      ))}
    </ul>
  );
}
```

## Discriminated Unions for State

Model complex states with discriminated unions:

```tsx
type AsyncState<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; data: T }
  | { status: "error"; error: Error };

function DataDisplay({ state }: { state: AsyncState<User[]> }) {
  switch (state.status) {
    case "idle":
      return <p>Ready to load</p>;
    case "loading":
      return <Spinner />;
    case "success":
      return <UserList users={state.data} />;
    case "error":
      return <ErrorBanner message={state.error.message} />;
  }
}
```

## Useful Utility Types

TypeScript provides built-in utility types:

- `Partial<T>` — Make all properties optional
- `Required<T>` — Make all properties required
- `Pick<T, K>` — Select specific properties
- `Omit<T, K>` — Exclude specific properties
- `Record<K, V>` — Create a dictionary type

```tsx
type UserPreview = Pick<User, "id" | "name" | "avatar">;
type UserSettings = Partial<User>;
type UserById = Record<string, User>;
```

## Conclusion

TypeScript makes your React code more predictable and easier to refactor. Start with strict mode and let the compiler guide you!
