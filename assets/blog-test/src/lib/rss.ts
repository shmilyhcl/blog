import RSS from "rss";
import { getAllPostsMeta, getPostBySlug } from "./posts";

const SITE_URL = process.env.SITE_URL ?? "http://localhost:3000";

/** Generate an RSS 2.0 XML feed from the blog posts. */
export async function generateRssFeed(): Promise<string> {
  const posts = getAllPostsMeta();

  const feed = new RSS({
    title: "My Blog",
    description: "A blog about development, design, and more.",
    feed_url: `${SITE_URL}/rss.xml`,
    site_url: SITE_URL,
    language: "en",
    pubDate: posts.length > 0 ? posts[0].date : new Date().toISOString(),
  });

  for (const post of posts) {
    const full = await getPostBySlug(post.slug);
    feed.item({
      title: post.title,
      description: post.excerpt,
      url: `${SITE_URL}/posts/${post.slug}`,
      date: new Date(post.date),
      author: "Blog Author",
      categories: [post.category, ...post.tags],
      ...(full ? { custom_elements: [{ "content:encoded": full.contentHtml }] } : {}),
    });
  }

  return feed.xml({ indent: true });
}
