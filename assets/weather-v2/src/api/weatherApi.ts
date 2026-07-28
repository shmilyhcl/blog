import { API_BASE, FORMAT_JSON } from '../utils/constants';
import type { WeatherData, WeatherResponse } from '../types/weather';
import { parseWeatherResponse } from '../utils/formatters';

export async function fetchWeather(
  query: string,
  locationName: string
): Promise<WeatherData> {
  const url = `${API_BASE}/${encodeURIComponent(query)}${FORMAT_JSON}&lang=zh`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`获取天气失败: ${response.status} ${response.statusText}`);
  }

  const data: WeatherResponse = await response.json();

  if (!data.current_condition?.length) {
    throw new Error('未找到该城市的天气数据');
  }

  return parseWeatherResponse(data, locationName);
}

export async function searchCities(query: string): Promise<string[]> {
  if (!query || query.length < 2) return [];

  try {
    const url = `${API_BASE}/${encodeURIComponent(query)}?format=j1`;
    const response = await fetch(url);
    if (!response.ok) return [];

    const data: WeatherResponse = await response.json();
    const areaNames = data.nearest_area?.[0]?.areaName?.map((a) => a.value) ?? [];
    return [...new Set(areaNames)].filter(Boolean);
  } catch {
    return [];
  }
}
