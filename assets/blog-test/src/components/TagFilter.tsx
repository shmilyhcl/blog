import type { TagInfo } from "@/types";

interface Props {
  tags: TagInfo[];
}

/** Tag cloud showing all tags with post counts. */
export default function TagFilter({ tags }: Props) {
  if (tags.length === 0) {
    return <p className="text-sm text-gray-400">No tags yet.</p>;
  }

  return (
    <div className="flex flex-wrap gap-2">
      {tags.map((tag) => (
        <a
          key={tag.name}
          href={`/tags/${tag.name}`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-full text-sm text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
        >
          <span>#{tag.name}</span>
          <span className="text-xs text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded-full">
            {tag.count}
          </span>
        </a>
      ))}
    </div>
  );
}
