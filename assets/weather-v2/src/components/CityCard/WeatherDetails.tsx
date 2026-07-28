import type { WeatherData } from '../../types/weather';
import { formatTemp, formatWind, formatTime, formatDay } from '../../utils/formatters';
import WeatherIcon, { getConditionText } from './WeatherIcon';
import { Droplets, Wind, Eye, Gauge, Sunrise, Sunset } from 'lucide-react';
import styles from './CityCard.module.css';

interface WeatherDetailsProps {
  weather: WeatherData;
}

export default function WeatherDetails({ weather }: WeatherDetailsProps) {
  const today = weather.forecast[0];

  return (
    <div className={styles.details}>
      {/* Current details */}
      <div className={styles.detailGrid}>
        <div className={styles.detailItem}>
          <Droplets size={16} />
          <span>湿度 {weather.current.humidity}%</span>
        </div>
        <div className={styles.detailItem}>
          <Wind size={16} />
          <span>{formatWind(weather.current.windSpeed, weather.current.windDir)}</span>
        </div>
        <div className={styles.detailItem}>
          <Eye size={16} />
          <span>能见度 {weather.current.visibility} km</span>
        </div>
        <div className={styles.detailItem}>
          <Gauge size={16} />
          <span>气压 {weather.current.pressure} hPa</span>
        </div>
        {today && (
          <>
            <div className={styles.detailItem}>
              <Sunrise size={16} />
              <span>日出 {today.sunrise}</span>
            </div>
            <div className={styles.detailItem}>
              <Sunset size={16} />
              <span>日落 {today.sunset}</span>
            </div>
          </>
        )}
      </div>

      {/* Today's hourly forecast */}
      {today && today.hourly.length > 0 && (
        <div className={styles.hourlySection}>
          <h4>今日逐时</h4>
          <div className={styles.hourlyScroll}>
            {today.hourly.slice(0, 12).map((hour) => (
              <div key={hour.time} className={styles.hourlyItem}>
                <span className={styles.hourlyTime}>{formatTime(hour.time)}</span>
                <WeatherIcon code={hour.weatherCode} size={20} />
                <span className={styles.hourlyTemp}>{formatTemp(hour.temp)}</span>
                {hour.chanceOfRain > 20 && (
                  <span className={styles.rainChance}>{hour.chanceOfRain}%</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multi-day forecast */}
      {weather.forecast.length > 1 && (
        <div className={styles.forecastSection}>
          <h4>未来几天</h4>
          <div className={styles.forecastList}>
            {weather.forecast.slice(1, 4).map((day) => (
              <div key={day.date} className={styles.forecastItem}>
                <span className={styles.forecastDay}>{formatDay(day.date)}</span>
                <WeatherIcon code={day.weatherCode} size={20} />
                <span className={styles.forecastDesc}>{getConditionText(day.weatherCode)}</span>
                <div className={styles.forecastTemps}>
                  <span className={styles.tempHigh}>{formatTemp(day.maxTemp)}</span>
                  <span className={styles.tempLow}>{formatTemp(day.minTemp)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
