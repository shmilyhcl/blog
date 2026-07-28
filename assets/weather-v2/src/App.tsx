import { AppProvider } from './context/AppContext';
import SearchBar from './components/SearchBar/SearchBar';
import CityList from './components/CityList/CityList';
import ThemeToggle from './components/ThemeToggle/ThemeToggle';
import RefreshControl from './components/RefreshControl/RefreshControl';
import SettingsPanel from './components/SettingsPanel/SettingsPanel';
import styles from './App.module.css';

function AppContent() {
  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <h1 className={styles.title}>🌤️ 天气</h1>
          <div className={styles.headerActions}>
            <ThemeToggle />
            <div className={styles.settingsWrapper}>
              <SettingsPanel />
            </div>
          </div>
        </div>
        <SearchBar />
        <div className={styles.controlsRow}>
          <RefreshControl />
        </div>
      </header>

      <main className={styles.main}>
        <CityList />
      </main>

      <footer className={styles.footer}>
        <p>数据来源: wttr.in · 每 15 分钟自动刷新</p>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  );
}
