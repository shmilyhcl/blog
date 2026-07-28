import { useState, useEffect, useRef, useCallback } from 'react';
import { fetchWeather } from '../services/weatherApi';
import type { WeatherData } from '../types/weather';

interface UseWeatherState {
  data: WeatherData | null;
  loading: boolean;
  error: string | null;
}

/**
 * 封装天气查询的状态管理
 * - 初始不请求（city 为空时）
 * - city 变化时自动重新请求
 * - 使用 AbortController 避免竞态
 */
export function useWeather(city: string) {
  const [state, setState] = useState<UseWeatherState>({
    data: null,
    loading: false,
    error: null,
  });

  const abortRef = useRef<AbortController | null>(null);

  const reload = useCallback(() => {
    if (!city.trim()) return;
    setState((prev) => ({ ...prev, loading: true, error: null }));

    // 取消上一次请求，避免快速输入时的竞态条件
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    fetchWeather(city)
      .then((data) => {
        if (!controller.signal.aborted) {
          setState({ data, loading: false, error: null });
        }
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) {
          setState({ data: null, loading: false, error: err.message });
        }
      });
  }, [city]);

  // city 变化时自动查询
  useEffect(() => {
    reload();
    return () => {
      abortRef.current?.abort();
    };
  }, [reload]);

  return { ...state, reload };
}
