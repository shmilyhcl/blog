import type { ForecastDay, WeatherResponse, WeatherData } from '../types/weather';

export function formatTemp(temp: number): string {
  return `${Math.round(temp)}°`;
}

export function formatWind(speed: number, direction: string): string {
  return `${direction} ${Math.round(speed)} km/h`;
}

export function formatTime(timeStr: string): string {
  const time = timeStr.replace(/^0+/, '');
  const hour = parseInt(time, 10);
  return `${hour.toString().padStart(2, '0')}:00`;
}

export function formatLastUpdated(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const diffMs = now.getTime() - timestamp;
  const diffMin = Math.floor(diffMs / 60000);

  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;

  const isToday = date.toDateString() === now.toDateString();
  if (isToday) {
    return `今天 ${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
}

export function formatDay(dateStr: string): string {
  const date = new Date(dateStr);
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  if (date.toDateString() === today.toDateString()) return '今天';
  if (date.toDateString() === tomorrow.toDateString()) return '明天';

  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return days[date.getDay()];
}

export function parseWeatherResponse(data: WeatherResponse, locationName: string): WeatherData {
  const current = data.current_condition[0];
  const forecast: ForecastDay[] = data.weather.map((day) => ({
    date: day.date,
    maxTemp: parseInt(day.maxtempC),
    minTemp: parseInt(day.mintempC),
    weatherCode: parseInt(day.hourly[4]?.weatherCode ?? '113'),
    hourly: day.hourly.map((h) => ({
      time: h.time,
      temp: parseInt(h.tempC),
      weatherCode: parseInt(h.weatherCode),
      chanceOfRain: parseInt(h.chanceofrain),
    })),
    chanceOfRain: parseInt(day.hourly[4]?.chanceofrain ?? '0'),
    sunrise: day.astronomy[0]?.sunrise ?? '',
    sunset: day.astronomy[0]?.sunset ?? '',
  }));

  return {
    location: locationName,
    current: {
      temp: parseInt(current.temp_C),
      feelsLike: parseInt(current.FeelsLikeC),
      humidity: parseInt(current.humidity),
      windSpeed: parseInt(current.windspeedKmph),
      windDir: current.winddir16Point,
      description: current.weatherDesc[0]?.value ?? '',
      weatherCode: parseInt(current.weatherCode),
      visibility: parseInt(current.visibility),
      pressure: parseInt(current.pressure),
      uvIndex: parseInt(current.uvIndex),
    },
    forecast,
    lastUpdated: Date.now(),
  };
}
