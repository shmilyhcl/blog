export const API_BASE = '/api';
export const FORMAT_JSON = '?format=j1';

export const DEFAULT_CITIES = [
  { id: 'beijing', name: '北京', query: 'Beijing', pinned: false },
  { id: 'shanghai', name: '上海', query: 'Shanghai', pinned: false },
];

export const REFRESH_OPTIONS = [
  { value: 5 as const, label: '5 分钟' },
  { value: 15 as const, label: '15 分钟' },
  { value: 30 as const, label: '30 分钟' },
  { value: 0 as const, label: '手动' },
];

export const CARD_SIZE_OPTIONS = [
  { value: 'compact' as const, label: '紧凑' },
  { value: 'standard' as const, label: '标准' },
  { value: 'detailed' as const, label: '详细' },
];

export const STORAGE_KEYS = {
  CITIES: 'weather-v2-cities',
  PREFERENCES: 'weather-v2-preferences',
  WEATHER_CACHE: 'weather-v2-cache',
} as const;

export const WEATHER_CONDITIONS: Record<string, { description: string; icon: string }> = {
  '113': { description: '晴', icon: 'sun' },
  '116': { description: '局部多云', icon: 'cloud-sun' },
  '119': { description: '多云', icon: 'cloud' },
  '122': { description: '阴天', icon: 'cloud' },
  '143': { description: '薄雾', icon: 'cloud-fog' },
  '176': { description: '局部小雨', icon: 'cloud-drizzle' },
  '179': { description: '局部小雪', icon: 'cloud-snow' },
  '182': { description: '局部雨夹雪', icon: 'cloud-snow' },
  '185': { description: '局部冻雨', icon: 'cloud-snow' },
  '200': { description: '局部雷阵雨', icon: 'cloud-lightning' },
  '227': { description: '吹雪', icon: 'wind' },
  '230': { description: '暴风雪', icon: 'wind' },
  '248': { description: '雾', icon: 'cloud-fog' },
  '260': { description: '冻雾', icon: 'cloud-fog' },
  '263': { description: '毛毛雨', icon: 'cloud-drizzle' },
  '266': { description: '小雨', icon: 'cloud-drizzle' },
  '281': { description: '冻毛毛雨', icon: 'cloud-snow' },
  '284': { description: '大冻毛毛雨', icon: 'cloud-snow' },
  '293': { description: '局部小雨', icon: 'cloud-rain' },
  '296': { description: '小雨', icon: 'cloud-rain' },
  '299': { description: '局部中雨', icon: 'cloud-rain' },
  '302': { description: '中雨', icon: 'cloud-rain' },
  '305': { description: '局部大雨', icon: 'cloud-rain-wind' },
  '308': { description: '大雨', icon: 'cloud-rain-wind' },
  '311': { description: '小冻雨', icon: 'cloud-snow' },
  '314': { description: '中大冻雨', icon: 'cloud-snow' },
  '317': { description: '小雨夹雪', icon: 'cloud-snow' },
  '320': { description: '中大雨夹雪', icon: 'cloud-snow' },
  '323': { description: '局部小雪', icon: 'cloud-snow' },
  '326': { description: '小雪', icon: 'snowflake' },
  '329': { description: '局部中雪', icon: 'snowflake' },
  '332': { description: '中雪', icon: 'snowflake' },
  '335': { description: '局部大雪', icon: 'snowflake' },
  '338': { description: '大雪', icon: 'snowflake' },
  '350': { description: '冰粒', icon: 'cloud-snow' },
  '353': { description: '小阵雨', icon: 'cloud-rain' },
  '356': { description: '中大阵雨', icon: 'cloud-rain-wind' },
  '359': { description: '暴雨', icon: 'cloud-rain-wind' },
  '362': { description: '小雨夹雪', icon: 'cloud-snow' },
  '365': { description: '中大雨夹雪', icon: 'cloud-snow' },
  '368': { description: '小阵雪', icon: 'cloud-snow' },
  '371': { description: '中大阵雪', icon: 'cloud-snow' },
  '374': { description: '小冰粒', icon: 'cloud-snow' },
  '377': { description: '中大冰粒', icon: 'cloud-snow' },
  '386': { description: '局部雷阵雨', icon: 'cloud-lightning' },
  '389': { description: '中大雷阵雨', icon: 'cloud-lightning' },
  '392': { description: '局部雷阵雪', icon: 'cloud-lightning' },
  '395': { description: '中大雷阵雪', icon: 'cloud-lightning' },
};
