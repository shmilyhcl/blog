import { useState, useEffect, useCallback } from 'react';
import type { ThemeMode, CardSize, RefreshInterval, UserPreferences } from '../types/weather';
import { getItem, setItem, STORAGE_KEYS } from '../utils/storage';

const DEFAULT_PREFERENCES: UserPreferences = {
  theme: 'light',
  refreshInterval: 15,
  cardSize: 'standard',
};

export function usePreferences() {
  const [preferences, setPreferencesState] = useState<UserPreferences>(() =>
    getItem(STORAGE_KEYS.PREFERENCES, DEFAULT_PREFERENCES)
  );

  const updatePreferences = useCallback((updates: Partial<UserPreferences>) => {
    setPreferencesState((prev) => {
      const next = { ...prev, ...updates };
      setItem(STORAGE_KEYS.PREFERENCES, next);
      return next;
    });
  }, []);

  const setTheme = useCallback((theme: ThemeMode) => updatePreferences({ theme }), [updatePreferences]);
  const setRefreshInterval = useCallback(
    (refreshInterval: RefreshInterval) => updatePreferences({ refreshInterval }),
    [updatePreferences]
  );
  const setCardSize = useCallback(
    (cardSize: CardSize) => updatePreferences({ cardSize }),
    [updatePreferences]
  );

  // Apply theme to document
  useEffect(() => {
    const root = document.documentElement;
    if (preferences.theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }
  }, [preferences.theme]);

  // Check system preference on mount
  useEffect(() => {
    const saved = getItem(STORAGE_KEYS.PREFERENCES, null);
    if (saved === null) {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      setPreferencesState((prev) => {
        const next = { ...prev, theme: (prefersDark ? 'dark' : 'light') as ThemeMode };
        setItem(STORAGE_KEYS.PREFERENCES, next);
        return next;
      });
    }
  }, []);

  return {
    preferences,
    setTheme,
    setRefreshInterval,
    setCardSize,
  };
}

export type UsePreferencesReturn = ReturnType<typeof usePreferences>;
