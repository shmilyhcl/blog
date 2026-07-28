import { useState } from 'react';
import SearchBar from './components/SearchBar';
import WeatherCard from './components/WeatherCard';
import { useWeather } from './hooks/useWeather';
import styles from './App.module.css';

export default function App() {
  const [city, setCity] = useState('');
  const { data, loading, error } = useWeather(city);

  return (
    <div className={styles.container}>
      <div className={styles.content}>
        <h1 className={styles.title}>🌤️ 天气查询</h1>
        <p className={styles.subtitle}>输入城市名称，获取实时天气信息</p>

        <SearchBar onSearch={setCity} loading={loading} />

        {loading && (
          <div className={styles.status}>正在查询天气...</div>
        )}

        {error && (
          <div className={styles.error}>
            <span>⚠️</span> {error}
          </div>
        )}

        {data && !loading && <WeatherCard data={data} />}

        {!data && !loading && !error && (
          <div className={styles.hint}>
            👆 试试搜索 "Beijing" 或 "Tokyo"
          </div>
        )}
      </div>
    </div>
  );
}
