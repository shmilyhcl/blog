import type { PostMeta } from "@/types";

interface Props {
  post: PostMeta;
}

/** Compact card showing post title, date, category, excerpt, and tags. */
export default function PostCard({ post }: Props) {
  return (
    <article className="bg-white rounded-lg shadow-sm border border-gray-100 p-6 hover:shadow-md transition-shadow">
      <a href={`/posts/${post.slug}`} className="block">
        <div className="flex items-center gap-2 text-xs text-gray-500 mb-2">
          <time dateTime={post.date}>{formatDate(post.date)}</time>
          <span className="text-gray-300">•</span>
          <span className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded-full">
            {post.category}
          </span>
        </div>
        <h2 className="text-xl font-semibold text-gray-900 hover:text-blue-600 transition-colors mb-2">
          {post.title}
        </h2>
        {post.excerpt && (
          <p className="text-gray-600 text-sm leading-relaxed mb-3">{post.excerpt}</p>
        )}
        {post.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {post.tags.map((tag) => (
              <a
                key={tag}
                href={`/tags/${tag}`}
                className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs rounded-full hover:bg-gray-200 transition-colors"
              >
                #{tag}
              </a>
            ))}
          </div>
        )}
      </a>
    </article>
  );
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}
