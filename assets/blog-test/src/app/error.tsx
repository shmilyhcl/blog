"use client";

import Layout from "@/components/Layout";

export default function Error() {
  return (
    <Layout>
      <div className="text-center py-20">
        <h1 className="text-2xl font-bold text-gray-900 mb-4">Something went wrong</h1>
        <p className="text-gray-500 mb-6">Please try again later.</p>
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
