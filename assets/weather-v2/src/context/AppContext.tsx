import { createContext, useContext, type ReactNode } from 'react';
import { useCities, type UseCitiesReturn } from '../hooks/useCities';
import { useWeather, type UseWeatherReturn } from '../hooks/useWeather';
import { usePreferences, type UsePreferencesReturn } from '../hooks/useTheme';

interface AppContextValue {
  cities: UseCitiesReturn;
  weather: UseWeatherReturn;
  preferences: UsePreferencesReturn;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const cities = useCities();
  const preferences = usePreferences();
  const weather = useWeather(cities.cities, preferences.preferences.refreshInterval);

  return (
    <AppContext.Provider value={{ cities, weather, preferences }}>
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useAppContext must be used within AppProvider');
  }
  return ctx;
}
