import { notFound } from "next/navigation";
import Layout from "@/components/Layout";
import PostContent from "@/components/PostContent";
import CommentSection from "@/components/CommentSection";
import { getPostBySlug, getAllPostsMeta } from "@/lib/posts";

/** Static param generation for all posts at build time. */
export function generateStaticParams() {
  return getAllPostsMeta().map((p) => ({ slug: p.slug }));
}

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function PostPage({ params }: Props) {
  const { slug } = await params;
  const post = await getPostBySlug(slug);

  if (!post) {
    notFound();
  }

  return (
    <Layout>
      <PostContent
        title={post.title}
        contentHtml={post.contentHtml}
        date={post.date}
        category={post.category}
        tags={post.tags}
      />
      <CommentSection postSlug={slug} />
    </Layout>
  );
}
