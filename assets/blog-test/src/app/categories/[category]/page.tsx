import { notFound } from "next/navigation";
import Layout from "@/components/Layout";
import PostCard from "@/components/PostCard";
import { getPostsByCategory, getAllCategories } from "@/lib/posts";

/** Generate static paths for all existing categories. */
export function generateStaticParams() {
  return getAllCategories().map((c) => ({ category: c.name }));
}

interface Props {
  params: Promise<{ category: string }>;
}

export default async function CategoryPage({ params }: Props) {
  const { category } = await params;
  const posts = getPostsByCategory(category);

  if (posts.length === 0) {
    notFound();
  }

  return (
    <Layout>
      <section>
        <div className="mb-6">
          <a href="/categories" className="text-sm text-blue-600 hover:underline">
            ← All Categories
          </a>
          <h1 className="text-2xl font-bold text-gray-900 mt-2">
            Category: {category}
          </h1>
          <p className="text-gray-500 text-sm">
            {posts.length} {posts.length === 1 ? "article" : "articles"}
          </p>
        </div>
        <div className="space-y-4">
          {posts.map((post) => (
            <PostCard key={post.slug} post={post} />
          ))}
        </div>
      </section>
    </Layout>
  );
}
