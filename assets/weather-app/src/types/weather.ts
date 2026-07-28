export interface WeatherData {
  city: string;
  country: string;
  temperature: number;       // 摄氏度
  feelsLike: number;         // 体感温度
  humidity: number;          // 百分比
  description: string;       // 天气描述，如 "Sunny"
  icon: string;              // 天气图标 emoji
  windSpeed: number;         // km/h
  visibility: number;        // km
}
