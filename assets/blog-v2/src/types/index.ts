export interface PostMeta {
  title: string;
  date: string;
  tags: string[];
  excerpt: string;
}

export interface Post extends PostMeta {
  id: string;
  slug: string;
  content: string;
}

export type Theme = "light" | "dark";
