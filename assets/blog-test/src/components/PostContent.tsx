interface Props {
  title: string;
  contentHtml: string;
  date: string;
  category: string;
  tags: string[];
}

/** Render a full post: metadata header, HTML content, and back-to-tags link. */
export default function PostContent({ title, contentHtml, date, category, tags }: Props) {
  return (
    <article>
      {/* Header */}
      <header className="mb-8">
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-3">
          <time dateTime={date}>{formatDate(date)}</time>
          <span className="text-gray-300">•</span>
          <a
            href={`/categories/${category}`}
            className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded-full hover:bg-blue-100 transition-colors"
          >
            {category}
          </a>
        </div>
        <h1 className="text-3xl font-bold text-gray-900 mb-4">{title}</h1>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <a
                key={tag}
                href={`/tags/${tag}`}
                className="px-2 py-0.5 bg-gray-100 text-gray-600 text-sm rounded-full hover:bg-gray-200 transition-colors"
              >
                #{tag}
              </a>
            ))}
          </div>
        )}
      </header>

      {/* Content */}
      <div
        className="prose prose-gray max-w-none
          prose-headings:font-semibold prose-headings:text-gray-900
          prose-a:text-blue-600 prose-a:no-underline hover:prose-a:underline
          prose-code:bg-gray-100 prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded
          prose-code:text-sm prose-code:text-pink-600
          prose-pre:bg-gray-900 prose-pre:text-gray-100 prose-pre:rounded-lg
          prose-img:rounded-lg
          prose-li:marker:text-gray-400"
        dangerouslySetInnerHTML={{ __html: contentHtml }}
      />
    </article>
  );
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}
