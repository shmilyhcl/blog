import Layout from "@/components/Layout";

export default function NotFound() {
  return (
    <Layout>
      <div className="text-center py-20">
        <h1 className="text-6xl font-bold text-gray-300 mb-4">404</h1>
        <p className="text-xl text-gray-500 mb-6">Page not found</p>
        <a
          href="/"
          className="inline-block px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
        >
          Back to Home
        </a>
      </div>
    </Layout>
  );
}
