import '@testing-library/jest-dom';

// jsdom's localStorage implementation is incomplete in some vitest versions.
// Ensure .clear() is available.
if (typeof localStorage !== 'undefined' && typeof localStorage.clear !== 'function') {
  const store: Record<string, string> = {};
  const mockStorage: Storage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] ?? null,
  };
  Object.defineProperty(window, 'localStorage', { value: mockStorage });
}
