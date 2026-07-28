import type { WeatherData } from '../types/weather';

/**
 * wttr.in 返回的原始 JSON 结构（仅抽取我们需要的字段）
 * 文档: https://github.com/chubin/wttr.in#json
 */
interface WttrResponse {
  nearest_area: Array<{
    areaName: Array<{ value: string }>;
    country: Array<{ value: string }>;
  }>;
  current_condition: Array<{
    temp_C: string;
    FeelsLikeC: string;
    humidity: string;
    weatherDesc: Array<{ value: string }>;
    weatherCode: string;
    windspeedKmph: string;
    visibility: string;
  }>;
}

const WEATHER_ICONS: Record<string, string> = {
  '113': '☀️',  // Sunny
  '116': '⛅',  // Partly cloudy
  '119': '☁️',  // Cloudy
  '122': '☁️',  // Overcast
  '143': '🌫️',  // Mist
  '176': '🌦️',  // Patchy rain nearby
  '200': '⛈️',  // Thundery outbreaks nearby
  '227': '🌬️',  // Blowing snow
  '230': '❄️',  // Blizzard
  '248': '🌫️',  // Fog
  '263': '🌦️',  // Patchy light drizzle
  '266': '🌦️',  // Light drizzle
  '281': '🌨️',  // Freezing drizzle
  '293': '🌦️',  // Patchy light rain
  '296': '🌧️',  // Light rain
  '299': '🌧️',  // Moderate rain at times
  '302': '🌧️',  // Moderate rain
  '305': '🌧️',  // Heavy rain at times
  '308': '🌧️',  // Heavy rain
  '311': '🌨️',  // Light freezing rain
  '314': '🌨️',  // Moderate or heavy freezing rain
  '317': '🌨️',  // Light sleet
  '320': '🌨️',  // Moderate or heavy sleet
  '323': '🌨️',  // Patchy light snow
  '326': '🌨️',  // Light snow
  '329': '❄️',  // Patchy moderate snow
  '332': '❄️',  // Moderate snow
  '335': '❄️',  // Patchy heavy snow
  '338': '❄️',  // Heavy snow
  '353': '🌦️',  // Light rain shower
  '356': '🌧️',  // Moderate or heavy rain shower
  '359': '🌧️',  // Torrential rain shower
  '362': '🌨️',  // Light sleet showers
  '365': '🌨️',  // Moderate or heavy sleet showers
  '368': '🌨️',  // Light snow showers
  '371': '❄️',  // Moderate or heavy snow showers
  '374': '🌨️',  // Light showers of ice pellets
  '377': '🌨️',  // Moderate or heavy showers of ice pellets
  '386': '⛈️',  // Patchy light rain with thunder
  '389': '⛈️',  // Moderate or heavy rain with thunder
  '392': '⛈️',  // Patchy light snow with thunder
  '395': '⛈️',  // Moderate or heavy snow with thunder
};

/**
 * 根据城市名称查询当前天气
 * 使用 wttr.in 的 JSON 接口，无需 API Key
 */
export async function fetchWeather(city: string): Promise<WeatherData> {
  const url = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;
  const response = await fetch(url);

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(`找不到城市「${city}」，请检查拼写`);
    }
    throw new Error(`天气服务请求失败 (${response.status})`);
  }

  const data = (await response.json()) as WttrResponse;

  const area = data.nearest_area?.[0];
  const condition = data.current_condition?.[0];

  if (!area || !condition) {
    throw new Error('天气数据格式异常');
  }

  const weatherCode = condition.weatherCode;

  return {
    city: area.areaName[0].value,
    country: area.country[0].value,
    temperature: Number(condition.temp_C),
    feelsLike: Number(condition.FeelsLikeC),
    humidity: Number(condition.humidity),
    description: condition.weatherDesc[0].value,
    icon: WEATHER_ICONS[weatherCode] ?? '🌤️',
    windSpeed: Number(condition.windspeedKmph),
    visibility: Number(condition.visibility),
  };
}
