import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { remark } from "remark";
import html from "remark-html";
import type { Post, PostMeta } from "@/types";

/** Absolute path to the posts directory. */
const postsDir = path.join(process.cwd(), "content", "posts");

/**
 * Read all markdown files from content/posts/ and return their metadata
 * sorted by date descending.
 */
export function getAllPostsMeta(): PostMeta[] {
  if (!fs.existsSync(postsDir)) {
    return [];
  }

  const fileNames = fs.readdirSync(postsDir).filter((f) => f.endsWith(".md"));

  const posts: PostMeta[] = fileNames.map((fileName) => {
    const slug = fileName.replace(/\.md$/, "");
    const fullPath = path.join(postsDir, fileName);
    const fileContents = fs.readFileSync(fullPath, "utf-8");
    const { data } = matter(fileContents);

    return {
      slug,
      title: data.title ?? slug,
      date: data.date ?? "",
      category: data.category ?? "Uncategorized",
      tags: (data.tags as string[]) ?? [],
      excerpt: data.excerpt ?? "",
    };
  });

  return posts.sort((a, b) => (a.date > b.date ? -1 : 1));
}

/**
 * Get a single post by its slug, rendering Markdown to HTML.
 */
export async function getPostBySlug(slug: string): Promise<Post | null> {
  const fullPath = path.join(postsDir, `${slug}.md`);
  if (!fs.existsSync(fullPath)) {
    return null;
  }

  const fileContents = fs.readFileSync(fullPath, "utf-8");
  const { data, content } = matter(fileContents);

  const processed = await remark().use(html).process(content);
  const contentHtml = processed.toString();

  return {
    slug,
    title: data.title ?? slug,
    date: data.date ?? "",
    category: data.category ?? "Uncategorized",
    tags: (data.tags as string[]) ?? [],
    excerpt: data.excerpt ?? "",
    contentHtml,
  };
}

/** Get all unique tags with their post counts. */
export function getAllTags(): { name: string; count: number }[] {
  const posts = getAllPostsMeta();
  const map = new Map<string, number>();

  for (const post of posts) {
    for (const tag of post.tags) {
      map.set(tag, (map.get(tag) ?? 0) + 1);
    }
  }

  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

/** Get all unique categories with their post counts. */
export function getAllCategories(): { name: string; count: number }[] {
  const posts = getAllPostsMeta();
  const map = new Map<string, number>();

  for (const post of posts) {
    map.set(post.category, (map.get(post.category) ?? 0) + 1);
  }

  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

/** Get posts filtered by a specific tag. */
export function getPostsByTag(tag: string): PostMeta[] {
  return getAllPostsMeta().filter((p) => p.tags.includes(tag));
}

/** Get posts filtered by a specific category. */
export function getPostsByCategory(category: string): PostMeta[] {
  return getAllPostsMeta().filter((p) => p.category === category);
}
