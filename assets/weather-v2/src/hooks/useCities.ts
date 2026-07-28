import { useState, useCallback, useEffect } from 'react';
import type { CityConfig } from '../types/weather';
import { getItem, setItem, generateId, STORAGE_KEYS } from '../utils/storage';
import { DEFAULT_CITIES } from '../utils/constants';

export function useCities() {
  const [cities, setCities] = useState<CityConfig[]>(() =>
    getItem(STORAGE_KEYS.CITIES, DEFAULT_CITIES)
  );

  // Persist on change
  useEffect(() => {
    setItem(STORAGE_KEYS.CITIES, cities);
  }, [cities]);

  const addCity = useCallback((name: string, query: string) => {
    setCities((prev) => {
      // Don't add duplicates
      if (prev.some((c) => c.query === query)) return prev;
      const newCity: CityConfig = {
        id: generateId(),
        name,
        query,
        pinned: false,
      };
      return [...prev, newCity];
    });
  }, []);

  const removeCity = useCallback((id: string) => {
    setCities((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const togglePin = useCallback((id: string) => {
    setCities((prev) =>
      prev.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c))
    );
  }, []);

  const reorderCities = useCallback((activeId: string, overId: string) => {
    setCities((prev) => {
      const oldIndex = prev.findIndex((c) => c.id === activeId);
      const newIndex = prev.findIndex((c) => c.id === overId);
      if (oldIndex === -1 || newIndex === -1) return prev;

      const newCities = [...prev];
      const [moved] = newCities.splice(oldIndex, 1);
      newCities.splice(newIndex, 0, moved);
      return newCities;
    });
  }, []);

  return {
    cities,
    addCity,
    removeCity,
    togglePin,
    reorderCities,
  };
}

export type UseCitiesReturn = ReturnType<typeof useCities>;
