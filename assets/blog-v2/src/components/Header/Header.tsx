import { useTheme } from "../../hooks/useTheme.ts";
import "./Header.css";

interface HeaderProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onLogoClick: () => void;
}

export function Header({ searchQuery, onSearchChange, onLogoClick }: HeaderProps) {
  const { theme, toggleTheme } = useTheme();

  return (
    <header className="header">
      <div className="header__inner">
        <button
          className="header__logo"
          onClick={onLogoClick}
          aria-label="Go to homepage"
        >
          ✦ My Blog
        </button>

        <div className="header__search">
          <label htmlFor="search-input" className="sr-only">Search articles</label>
          <input
            id="search-input"
            className="header__search-input"
            type="search"
            placeholder="Search articles..."
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
            aria-label="Search articles"
          />
          {searchQuery && (
            <button
              className="header__search-clear"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
            >
              ✕
            </button>
          )}
        </div>

        <button
          className="header__theme-toggle"
          onClick={toggleTheme}
          aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
          aria-pressed={theme === "dark"}
          title={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
        >
          {theme === "light" ? "🌙" : "☀️"}
        </button>
      </div>
    </header>
  );
}
