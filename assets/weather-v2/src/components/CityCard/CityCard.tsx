import { useState, useCallback } from 'react';
import { Pin, PinOff, Trash2, ChevronDown, ChevronUp, AlertCircle } from 'lucide-react';
import type { CityConfig, CardSize } from '../../types/weather';
import WeatherIcon, { getConditionText } from './WeatherIcon';
import WeatherDetails from './WeatherDetails';
import { formatTemp, formatLastUpdated } from '../../utils/formatters';
import { useAppContext } from '../../context/AppContext';
import styles from './CityCard.module.css';

interface CityCardProps {
  city: CityConfig;
  size: CardSize;
  onRemove: () => void;
  onTogglePin: () => void;
}

export default function CityCard({ city, size, onRemove, onTogglePin }: CityCardProps) {
  const { weather } = useAppContext();
  const [expanded, setExpanded] = useState(false);

  const weatherData = weather.getWeather(city.id);
  const loading = weather.isLoading(city.id);
  const error = weather.getError(city.id);

  const refreshCity = useCallback(() => {
    weather.fetchCityWeather(city);
  }, [weather, city]);

  if (loading && !weatherData) {
    return (
      <div className={`${styles.card} ${styles[size]}`}>
        <div className={styles.skeleton}>
          <div className={styles.skeletonCity} />
          <div className={styles.skeletonTemp} />
          <div className={styles.skeletonDesc} />
        </div>
      </div>
    );
  }

  if (error && !weatherData) {
    return (
      <div className={`${styles.card} ${styles[size]}`}>
        <div className={styles.errorState}>
          <AlertCircle size={32} />
          <p>{error}</p>
          <button className={styles.retryBtn} onClick={refreshCity}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!weatherData) return null;

  return (
    <div className={`${styles.card} ${styles[size]} ${expanded ? styles.expanded : ''}`}>
      {/* Card Header */}
      <div className={styles.cardHeader}>
        <div className={styles.cityInfo}>
          <h3 className={styles.cityName}>{city.name}</h3>
          {city.pinned && <Pin size={14} className={styles.pinIndicator} />}
        </div>
        <div className={styles.actions}>
          <button
            className={styles.actionBtn}
            onClick={onTogglePin}
            aria-label={city.pinned ? '取消固定' : '固定城市'}
            title={city.pinned ? '取消固定' : '固定城市'}
          >
            {city.pinned ? <PinOff size={16} /> : <Pin size={16} />}
          </button>
          <button
            className={styles.actionBtn}
            onClick={() => setExpanded(!expanded)}
            aria-label={expanded ? '收起' : '展开'}
          >
            {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          <button
            className={`${styles.actionBtn} ${styles.removeBtn}`}
            onClick={onRemove}
            aria-label="删除城市"
            title="删除城市"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>

      {/* Main weather display */}
      <div className={styles.weatherMain}>
        <WeatherIcon code={weatherData.current.weatherCode} size={size === 'compact' ? 36 : 48} />
        <div className={styles.tempBlock}>
          <span className={styles.temperature}>{formatTemp(weatherData.current.temp)}</span>
          {size !== 'compact' && (
            <span className={styles.feelsLike}>体感 {formatTemp(weatherData.current.feelsLike)}</span>
          )}
        </div>
        {size !== 'compact' && (
          <div className={styles.conditionBlock}>
            <span className={styles.condition}>{getConditionText(weatherData.current.weatherCode)}</span>
            <span className={styles.updated}>{formatLastUpdated(weatherData.lastUpdated)}</span>
          </div>
        )}
      </div>

      {/* Standard size: brief info */}
      {size === 'standard' && !expanded && (
        <div className={styles.briefInfo}>
          <span>💧 {weatherData.current.humidity}%</span>
          <span>💨 {Math.round(weatherData.current.windSpeed)}km/h</span>
        </div>
      )}

      {/* Expanded details */}
      {expanded && <WeatherDetails weather={weatherData} />}
    </div>
  );
}
