import Layout from "@/components/Layout";
import PostCard from "@/components/PostCard";
import { getAllPostsMeta } from "@/lib/posts";

export default function Home() {
  const posts = getAllPostsMeta();

  return (
    <Layout>
      <section className="mb-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-2">Latest Posts</h1>
        <p className="text-gray-500">
          {posts.length} {posts.length === 1 ? "article" : "articles"} published
        </p>
      </section>

      {posts.length === 0 ? (
        <p className="text-gray-400 text-center py-12">No posts yet.</p>
      ) : (
        <div className="space-y-4">
          {posts.map((post) => (
            <PostCard key={post.slug} post={post} />
          ))}
        </div>
      )}
    </Layout>
  );
}
