export interface CityConfig {
  id: string;
  name: string;
  query: string;
  pinned: boolean;
}

export interface CurrentWeather {
  temp: number;
  feelsLike: number;
  humidity: number;
  windSpeed: number;
  windDir: string;
  description: string;
  weatherCode: number;
  visibility: number;
  pressure: number;
  uvIndex: number;
}

export interface HourlyForecast {
  time: string;
  temp: number;
  weatherCode: number;
  chanceOfRain: number;
}

export interface ForecastDay {
  date: string;
  maxTemp: number;
  minTemp: number;
  weatherCode: number;
  hourly: HourlyForecast[];
  chanceOfRain: number;
  sunrise: string;
  sunset: string;
}

export interface WeatherData {
  location: string;
  current: CurrentWeather;
  forecast: ForecastDay[];
  lastUpdated: number;
}

export interface WeatherResponse {
  current_condition: WttrCurrentCondition[];
  nearest_area: { areaName: { value: string }[] }[];
  weather: WttrWeatherDay[];
}

interface WttrCurrentCondition {
  temp_C: string;
  FeelsLikeC: string;
  humidity: string;
  windspeedKmph: string;
  winddir16Point: string;
  weatherDesc: { value: string }[];
  weatherCode: string;
  visibility: string;
  pressure: string;
  uvIndex: string;
}

interface WttrWeatherDay {
  date: string;
  maxtempC: string;
  mintempC: string;
  hourly: WttrHourly[];
  astronomy: { sunrise: string; sunset: string }[];
}

interface WttrHourly {
  time: string;
  tempC: string;
  weatherCode: string;
  chanceofrain: string;
}

export type ThemeMode = 'light' | 'dark';
export type CardSize = 'compact' | 'standard' | 'detailed';
export type RefreshInterval = 5 | 15 | 30 | 0;

export interface UserPreferences {
  theme: ThemeMode;
  refreshInterval: RefreshInterval;
  cardSize: CardSize;
}

export interface AppSettings {
  cities: CityConfig[];
  preferences: UserPreferences;
}
