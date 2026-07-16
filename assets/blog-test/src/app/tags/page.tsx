import Layout from "@/components/Layout";
import TagFilter from "@/components/TagFilter";
import { getAllTags } from "@/lib/posts";

export default function TagsPage() {
  const tags = getAllTags();

  return (
    <Layout>
      <section>
        <h1 className="text-3xl font-bold text-gray-900 mb-2">Tags</h1>
        <p className="text-gray-500 mb-6">Browse articles by tag</p>
        <TagFilter tags={tags} />
      </section>
    </Layout>
  );
}
