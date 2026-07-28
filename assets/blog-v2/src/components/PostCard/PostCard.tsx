import type { Post } from "../../types/index.ts";
import "./PostCard.css";

interface PostCardProps {
  post: Post;
  onClick: (slug: string) => void;
}

export function PostCard({ post, onClick }: PostCardProps) {
  return (
    <article
      className="post-card"
      onClick={() => onClick(post.slug)}
      onKeyDown={e => { if (e.key === "Enter") onClick(post.slug); }}
      role="button"
      tabIndex={0}
      aria-label={`Read article: ${post.title}`}
    >
      <div className="post-card__tags">
        {post.tags.map(tag => (
          <span key={tag} className="post-card__tag">{tag}</span>
        ))}
      </div>
      <h2 className="post-card__title">{post.title}</h2>
      <p className="post-card__excerpt">{post.excerpt}</p>
      <time className="post-card__date" dateTime={post.date}>
        {new Date(post.date).toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        })}
      </time>
    </article>
  );
}
