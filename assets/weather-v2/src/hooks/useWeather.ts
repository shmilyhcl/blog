import { useState, useCallback, useEffect, useRef } from 'react';
import type { CityConfig, WeatherData } from '../types/weather';
import type { RefreshInterval } from '../types/weather';
import { fetchWeather } from '../api/weatherApi';
import { getItem, setItem, STORAGE_KEYS } from '../utils/storage';

interface WeatherState {
  data: Record<string, WeatherData>;
  loading: Record<string, boolean>;
  errors: Record<string, string | null>;
}

export function useWeather(cities: CityConfig[], refreshInterval: RefreshInterval) {
  const [weatherState, setWeatherState] = useState<WeatherState>(() => ({
    data: getItem(STORAGE_KEYS.WEATHER_CACHE, {}),
    loading: {},
    errors: {},
  }));

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchCityWeather = useCallback(async (city: CityConfig) => {
    setWeatherState((prev) => ({
      ...prev,
      loading: { ...prev.loading, [city.id]: true },
      errors: { ...prev.errors, [city.id]: null },
    }));

    try {
      const data = await fetchWeather(city.query, city.name);
      setWeatherState((prev) => {
        const newData = { ...prev.data, [city.id]: data };
        setItem(STORAGE_KEYS.WEATHER_CACHE, newData);
        return {
          ...prev,
          data: newData,
          loading: { ...prev.loading, [city.id]: false },
        };
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '获取天气失败';
      setWeatherState((prev) => ({
        ...prev,
        loading: { ...prev.loading, [city.id]: false },
        errors: { ...prev.errors, [city.id]: message },
      }));
    }
  }, []);

  // Fetch all cities
  const refreshAll = useCallback(() => {
    cities.forEach((city) => fetchCityWeather(city));
  }, [cities, fetchCityWeather]);

  // Initial fetch for new cities
  useEffect(() => {
    cities.forEach((city) => {
      const existing = weatherState.data[city.id];
      // Fetch if no data or data is older than 1 hour
      if (!existing || Date.now() - existing.lastUpdated > 3600000) {
        fetchCityWeather(city);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cities.length]);

  // Auto-refresh timer
  useEffect(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (refreshInterval > 0 && cities.length > 0) {
      timerRef.current = setInterval(() => {
        refreshAll();
      }, refreshInterval * 60 * 1000);
    }

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, [refreshInterval, cities.length, refreshAll]);

  const getWeather = useCallback(
    (cityId: string): WeatherData | undefined => weatherState.data[cityId],
    [weatherState.data]
  );

  const isLoading = useCallback(
    (cityId: string): boolean => weatherState.loading[cityId] ?? false,
    [weatherState.loading]
  );

  const getError = useCallback(
    (cityId: string): string | null => weatherState.errors[cityId] ?? null,
    [weatherState.errors]
  );

  return {
    getWeather,
    isLoading,
    getError,
    fetchCityWeather,
    refreshAll,
  };
}

export type UseWeatherReturn = ReturnType<typeof useWeather>;
