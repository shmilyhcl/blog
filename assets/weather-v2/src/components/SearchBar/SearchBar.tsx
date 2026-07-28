import { useState, useCallback, useRef, useEffect } from 'react';
import { Search, Plus, Loader2 } from 'lucide-react';
import { searchCities } from '../../api/weatherApi';
import { useAppContext } from '../../context/AppContext';
import styles from './SearchBar.module.css';

export default function SearchBar() {
  const { cities } = useAppContext();
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSearch = useCallback((value: string) => {
    setQuery(value);

    if (timeoutRef.current) clearTimeout(timeoutRef.current);

    if (value.length < 2) {
      setSuggestions([]);
      setShowDropdown(false);
      return;
    }

    timeoutRef.current = setTimeout(async () => {
      setSearching(true);
      const results = await searchCities(value);
      // Filter out already-added cities
      const existingQueries = new Set(cities.cities.map((c) => c.query.toLowerCase()));
      const filtered = results.filter((r) => !existingQueries.has(r.toLowerCase()));
      setSuggestions(filtered);
      setSearching(false);
      setShowDropdown(true);
    }, 400);
  }, [cities.cities]);

  const handleSelect = useCallback((name: string) => {
    cities.addCity(name, name);
    setQuery('');
    setSuggestions([]);
    setShowDropdown(false);
  }, [cities]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && query.length >= 2 && suggestions.length === 0) {
      // If no suggestions, add as-is
      cities.addCity(query, query);
      setQuery('');
      setShowDropdown(false);
    }
    if (e.key === 'Escape') {
      setShowDropdown(false);
    }
  };

  return (
    <div className={styles.wrapper} ref={wrapperRef}>
      <div className={styles.inputContainer}>
        <Search size={18} className={styles.searchIcon} />
        <input
          type="text"
          value={query}
          onChange={(e) => handleSearch(e.target.value)}
          onFocus={() => suggestions.length > 0 && setShowDropdown(true)}
          onKeyDown={handleKeyDown}
          placeholder="搜索城市...（输入2个字符开始）"
          className={styles.input}
          aria-label="搜索城市"
        />
        {searching && <Loader2 size={18} className={styles.spinner} />}
      </div>

      {showDropdown && suggestions.length > 0 && (
        <ul className={styles.dropdown} role="listbox">
          {suggestions.map((suggestion) => (
            <li
              key={suggestion}
              className={styles.suggestion}
              role="option"
              aria-selected={false}
              onClick={() => handleSelect(suggestion)}
            >
              <span>{suggestion}</span>
              <Plus size={16} className={styles.addIcon} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
