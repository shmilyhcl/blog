import { TagList } from "../TagList/TagList.tsx";
import "./Sidebar.css";

interface SidebarProps {
  tags: string[];
  activeTag: string | null;
  onTagClick: (tag: string | null) => void;
  totalPosts: number;
  filteredCount: number;
}

export function Sidebar({
  tags,
  activeTag,
  onTagClick,
  totalPosts,
  filteredCount,
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar__section">
        <h3 className="sidebar__heading">Articles</h3>
        <p className="sidebar__stat">
          Showing <strong>{filteredCount}</strong> of <strong>{totalPosts}</strong>
        </p>
      </div>

      <div className="sidebar__section">
        <h3 className="sidebar__heading">Tags</h3>
        <TagList tags={tags} activeTag={activeTag} onTagClick={onTagClick} />
      </div>
    </aside>
  );
}
