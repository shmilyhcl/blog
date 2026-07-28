import "./TagList.css";

interface TagListProps {
  tags: string[];
  activeTag: string | null;
  onTagClick: (tag: string | null) => void;
}

export function TagList({ tags, activeTag, onTagClick }: TagListProps) {
  return (
    <div className="tag-list" role="group" aria-label="Filter by tag">
      <button
        className={`tag-list__item ${activeTag === null ? "tag-list__item--active" : ""}`}
        onClick={() => onTagClick(null)}
        aria-pressed={activeTag === null}
      >
        All
      </button>
      {tags.map(tag => (
        <button
          key={tag}
          className={`tag-list__item ${activeTag === tag ? "tag-list__item--active" : ""}`}
          onClick={() => onTagClick(activeTag === tag ? null : tag)}
          aria-pressed={activeTag === tag}
        >
          {tag}
        </button>
      ))}
    </div>
  );
}
