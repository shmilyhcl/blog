import { useState, useEffect, useCallback } from 'react';
import { getItem, setItem } from '../utils/storage';

/**
 * Generic hook that syncs React state with localStorage.
 * Initializes from storage, persists on every change.
 */
export function useLocalStorage<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => getItem(key, initialValue));

  useEffect(() => {
    setItem(key, value);
  }, [key, value]);

  const remove = useCallback(() => {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }, [key]);

  return [value, setValue, remove] as const;
}
