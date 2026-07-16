import Layout from "@/components/Layout";
import CategoryNav from "@/components/CategoryNav";
import { getAllCategories } from "@/lib/posts";

export default function CategoriesPage() {
  const categories = getAllCategories();

  return (
    <Layout>
      <section>
        <h1 className="text-3xl font-bold text-gray-900 mb-2">Categories</h1>
        <p className="text-gray-500 mb-6">Browse articles by category</p>
        <CategoryNav categories={categories} />
      </section>
    </Layout>
  );
}
