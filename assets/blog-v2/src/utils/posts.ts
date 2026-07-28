import type { Post } from "../types/index.ts";

// Import all markdown files from content/posts as raw strings
const rawPosts = import.meta.glob("../../content/posts/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/**
 * Parse a single markdown file's raw content into a Post object.
 * Expects YAML frontmatter delimited by --- at the top.
 */
function parsePost(filePath: string, raw: string): Post {
  const slugMatch = filePath.match(/\/([^/]+)\.md$/);
  const slug = slugMatch ? slugMatch[1] : filePath;

  // Split frontmatter from body
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!fmMatch) {
    throw new Error(`Invalid frontmatter in ${filePath}`);
  }

  const fmBlock = fmMatch[1];
  const content = fmMatch[2].trim();

  // Simple YAML parser for our known fields
  const title = extractField(fmBlock, "title") ?? slug;
  const date = extractField(fmBlock, "date") ?? new Date().toISOString().slice(0, 10);
  const excerpt = extractField(fmBlock, "excerpt") ?? "";
  const tagsStr = extractField(fmBlock, "tags") ?? "[]";

  // Parse tags: either a YAML array [a, b] or a single value
  const tags = parseTags(tagsStr);

  return {
    id: slug,
    slug,
    title: unquote(title),
    date,
    tags,
    excerpt: unquote(excerpt),
    content,
  };
}

function extractField(block: string, field: string): string | null {
  const match = block.match(new RegExp(`^${field}:\\s*(.+)$`, "m"));
  return match ? match[1].trim() : null;
}

function unquote(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseTags(raw: string): string[] {
  const trimmed = raw.trim();
  // YAML inline array: ["React", "TypeScript"] or [React, TypeScript]
  if (trimmed.startsWith("[")) {
    const inner = trimmed.slice(1, -1);
    return inner
      .split(",")
      .map(t => t.trim())
      .filter(Boolean)
      .map(unquote);
  }
  // Single tag
  return [unquote(trimmed)].filter(Boolean);
}

/**
 * Load and parse all posts, sorted by date descending.
 */
export function loadPosts(): Post[] {
  return Object.entries(rawPosts)
    .map(([path, raw]) => parsePost(path, raw))
    .sort((a, b) => (b.date > a.date ? 1 : -1));
}

/**
 * Extract all unique tags from posts, sorted alphabetically.
 */
export function getAllTags(posts: Post[]): string[] {
  const tagSet = new Set<string>();
  for (const post of posts) {
    for (const tag of post.tags) {
      tagSet.add(tag);
    }
  }
  return Array.from(tagSet).sort();
}

/**
 * Search posts by matching query against title, excerpt, and content.
 * Case-insensitive. Returns matching posts.
 */
export function searchPosts(posts: Post[], query: string): Post[] {
  const q = query.trim().toLowerCase();
  if (!q) return posts;
  return posts.filter(
    post =>
      post.title.toLowerCase().includes(q) ||
      post.excerpt.toLowerCase().includes(q) ||
      post.content.toLowerCase().includes(q),
  );
}

/**
 * Filter posts by a specific tag.
 */
export function filterByTag(posts: Post[], tag: string | null): Post[] {
  if (!tag) return posts;
  return posts.filter(post => post.tags.includes(tag));
}
