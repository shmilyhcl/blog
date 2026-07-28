import { useState, type FormEvent } from 'react';
import styles from './SearchBar.module.css';

interface SearchBarProps {
  onSearch: (city: string) => void;
  loading: boolean;
}

export default function SearchBar({ onSearch, loading }: SearchBarProps) {
  const [input, setInput] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (trimmed) {
      onSearch(trimmed);
    }
  };

  return (
    <form className={styles.form} onSubmit={handleSubmit}>
      <input
        className={styles.input}
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="输入城市名称，如 Beijing、Shanghai..."
        aria-label="城市名称"
      />
      <button
        className={styles.button}
        type="submit"
        disabled={loading || !input.trim()}
        aria-label="查询天气"
      >
        {loading ? '查询中...' : '查询'}
      </button>
    </form>
  );
}
