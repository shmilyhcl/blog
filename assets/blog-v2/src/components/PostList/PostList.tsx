import type { Post } from "../../types/index.ts";
import { PostCard } from "../PostCard/PostCard.tsx";
import "./PostList.css";

interface PostListProps {
  posts: Post[];
  onPostClick: (slug: string) => void;
}

export function PostList({ posts, onPostClick }: PostListProps) {
  if (posts.length === 0) {
    return (
      <div className="post-list__empty">
        <span className="post-list__empty-icon" role="img" aria-label="No articles">📭</span>
        <p className="post-list__empty-text">No articles found.</p>
        <p className="post-list__empty-hint">Try adjusting your search or filter.</p>
      </div>
    );
  }

  return (
    <div className="post-list">
      {posts.map(post => (
        <PostCard key={post.id} post={post} onClick={onPostClick} />
      ))}
    </div>
  );
}
