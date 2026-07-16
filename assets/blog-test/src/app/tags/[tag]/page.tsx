import { notFound } from "next/navigation";
import Layout from "@/components/Layout";
import PostCard from "@/components/PostCard";
import { getPostsByTag, getAllTags } from "@/lib/posts";

/** Generate static paths for all existing tags. */
export function generateStaticParams() {
  return getAllTags().map((t) => ({ tag: t.name }));
}

interface Props {
  params: Promise<{ tag: string }>;
}

export default async function TagPage({ params }: Props) {
  const { tag } = await params;
  const posts = getPostsByTag(tag);

  if (posts.length === 0) {
    notFound();
  }

  return (
    <Layout>
      <section>
        <div className="mb-6">
          <a href="/tags" className="text-sm text-blue-600 hover:underline">
            ← All Tags
          </a>
          <h1 className="text-2xl font-bold text-gray-900 mt-2">
            Posts tagged #{tag}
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
