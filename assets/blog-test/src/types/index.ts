/** A single blog post with parsed frontmatter and rendered HTML. */
export interface Post {
  slug: string;
  title: string;
  date: string;
  category: string;
  tags: string[];
  excerpt: string;
  contentHtml: string;
}

/** Metadata-only version used for listings (no HTML content). */
export type PostMeta = Omit<Post, "contentHtml">;

/** Tag with post count. */
export interface TagInfo {
  name: string;
  count: number;
}

/** Category with post count and sample posts. */
export interface CategoryInfo {
  name: string;
  count: number;
}

/** Comment entry stored in client state. */
export interface Comment {
  id: string;
  author: string;
  text: string;
  date: string;
}
