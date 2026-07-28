import { useMemo } from 'react';
import {
  Sun, Cloud, CloudRain, CloudDrizzle, CloudSnow, CloudLightning,
  CloudFog, CloudSun, Wind, Snowflake,
} from 'lucide-react';
import { WEATHER_CONDITIONS } from '../../utils/constants';

interface WeatherIconProps {
  code: number;
  size?: number;
  className?: string;
}

const ICON_MAP: Record<string, typeof Sun> = {
  'sun': Sun,
  'cloud': Cloud,
  'cloud-sun': CloudSun,
  'cloud-rain': CloudRain,
  'cloud-drizzle': CloudDrizzle,
  'cloud-snow': CloudSnow,
  'cloud-lightning': CloudLightning,
  'cloud-fog': CloudFog,
  'wind': Wind,
  'snowflake': Snowflake,
};

export default function WeatherIcon({ code, size = 32, className }: WeatherIconProps) {
  const iconName = useMemo(() => {
    return WEATHER_CONDITIONS[String(code)]?.icon ?? 'sun';
  }, [code]);

  const IconComponent = ICON_MAP[iconName] ?? Sun;

  return <IconComponent size={size} className={className} />;
}

export function getConditionText(code: number): string {
  return WEATHER_CONDITIONS[String(code)]?.description ?? '未知';
}
