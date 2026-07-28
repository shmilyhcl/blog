import type { WeatherData } from '../types/weather';
import styles from './WeatherCard.module.css';

interface WeatherCardProps {
  data: WeatherData;
}

export default function WeatherCard({ data }: WeatherCardProps) {
  return (
    <div className={styles.card}>
      <div className={styles.header}>
        <span className={styles.icon}>{data.icon}</span>
        <div>
          <h2 className={styles.city}>{data.city}</h2>
          <p className={styles.country}>{data.country}</p>
        </div>
      </div>

      <div className={styles.temperature}>
        {data.temperature}°C
      </div>

      <p className={styles.description}>{data.description}</p>

      <div className={styles.details}>
        <div className={styles.detailItem}>
          <span className={styles.detailLabel}>体感温度</span>
          <span className={styles.detailValue}>{data.feelsLike}°C</span>
        </div>
        <div className={styles.detailItem}>
          <span className={styles.detailLabel}>湿度</span>
          <span className={styles.detailValue}>{data.humidity}%</span>
        </div>
        <div className={styles.detailItem}>
          <span className={styles.detailLabel}>风速</span>
          <span className={styles.detailValue}>{data.windSpeed} km/h</span>
        </div>
        <div className={styles.detailItem}>
          <span className={styles.detailLabel}>能见度</span>
          <span className={styles.detailValue}>{data.visibility} km</span>
        </div>
      </div>
    </div>
  );
}
