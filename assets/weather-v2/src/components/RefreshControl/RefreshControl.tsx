import { useAppContext } from '../../context/AppContext';
import { REFRESH_OPTIONS } from '../../utils/constants';
import { RefreshCw } from 'lucide-react';
import styles from './RefreshControl.module.css';

export default function RefreshControl() {
  const { preferences, weather } = useAppContext();
  const { preferences: prefs, setRefreshInterval } = preferences;
  const interval = prefs.refreshInterval;

  return (
    <div className={styles.wrapper}>
      <button
        className={styles.refreshBtn}
        onClick={() => weather.refreshAll()}
        aria-label="手动刷新"
        title="立即刷新所有城市天气"
      >
        <RefreshCw size={18} />
      </button>
      <div className={styles.options}>
        {REFRESH_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            className={`${styles.option} ${interval === opt.value ? styles.active : ''}`}
            onClick={() => setRefreshInterval(opt.value)}
            aria-pressed={interval === opt.value}
            title={opt.value === 0 ? '关闭自动刷新' : `每 ${opt.value} 分钟刷新`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
