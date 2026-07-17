import type { FilterType } from '../types/todo';

interface FilterBarProps {
  filter: FilterType;
  counts: { all: number; active: number; completed: number };
  onFilterChange: (filter: FilterType) => void;
  onClearCompleted: () => void;
}

const FILTERS: { key: FilterType; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'completed', label: 'Completed' },
];

export function FilterBar({ filter, counts, onFilterChange, onClearCompleted }: FilterBarProps) {
  return (
    <div className="filter-bar">
      <div className="filter-bar__tabs">
        {FILTERS.map(({ key, label }) => (
          <button
            key={key}
            className={`filter-bar__tab ${filter === key ? 'filter-bar__tab--active' : ''}`}
            onClick={() => onFilterChange(key)}
            aria-pressed={filter === key}
          >
            {label} ({counts[key]})
          </button>
        ))}
      </div>
      {counts.completed > 0 && (
        <button className="filter-bar__clear" onClick={onClearCompleted}>
          Clear completed
        </button>
      )}
    </div>
  );
}
