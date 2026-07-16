import type { CategoryInfo } from "@/types";

interface Props {
  categories: CategoryInfo[];
}

/** Category list with post counts, suitable for sidebar or dedicated page. */
export default function CategoryNav({ categories }: Props) {
  if (categories.length === 0) {
    return <p className="text-sm text-gray-400">No categories yet.</p>;
  }

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {categories.map((cat) => (
        <a
          key={cat.name}
          href={`/categories/${cat.name}`}
          className="flex items-center justify-between px-4 py-3 bg-white border border-gray-200 rounded-lg hover:border-blue-400 hover:text-blue-600 transition-colors group"
        >
          <span className="font-medium text-gray-800 group-hover:text-blue-600">
            {cat.name}
          </span>
          <span className="text-sm text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full group-hover:bg-blue-50 group-hover:text-blue-500">
            {cat.count}
          </span>
        </a>
      ))}
    </div>
  );
}
