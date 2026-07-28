import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type { Post } from "../../types/index.ts";
import "./PostDetail.css";

interface PostDetailProps {
  post: Post;
  onBack: () => void;
}

export function PostDetail({ post, onBack }: PostDetailProps) {
  return (
    <article className="post-detail">
      <button className="post-detail__back" onClick={onBack} aria-label="Back to article list">
        ← Back to articles
      </button>

      <header className="post-detail__header">
        <div className="post-detail__tags">
          {post.tags.map(tag => (
            <span key={tag} className="post-detail__tag">{tag}</span>
          ))}
        </div>
        <h1 className="post-detail__title">{post.title}</h1>
        <time className="post-detail__date" dateTime={post.date}>
          {new Date(post.date).toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
          })}
        </time>
      </header>

      <div className="post-detail__content">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
        >
          {post.content}
        </ReactMarkdown>
      </div>
    </article>
  );
}
