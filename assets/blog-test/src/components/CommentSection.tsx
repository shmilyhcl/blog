"use client";

import { useState } from "react";
import type { Comment } from "@/types";

/** Comment section with local state — add and display comments. */
export default function CommentSection({ postSlug }: { postSlug: string }) {
  const [comments, setComments] = useState<Comment[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = localStorage.getItem(`comments-${postSlug}`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const [author, setAuthor] = useState("");
  const [text, setText] = useState("");

  const persist = (next: Comment[]) => {
    setComments(next);
    try {
      localStorage.setItem(`comments-${postSlug}`, JSON.stringify(next));
    } catch {
      // Storage full or unavailable — ignore
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!author.trim() || !text.trim()) return;

    const newComment: Comment = {
      id: crypto.randomUUID(),
      author: author.trim(),
      text: text.trim(),
      date: new Date().toISOString(),
    };

    persist([...comments, newComment]);
    setText("");
  };

  return (
    <section className="mt-12 pt-8 border-t border-gray-200">
      <h2 className="text-xl font-semibold mb-6">Comments ({comments.length})</h2>

      {/* Existing comments */}
      {comments.length > 0 ? (
        <div className="space-y-4 mb-6">
          {comments.map((c) => (
            <div key={c.id} className="bg-gray-50 rounded-lg p-4">
              <div className="flex items-center gap-2 mb-1">
                <span className="font-medium text-sm">{c.author}</span>
                <span className="text-xs text-gray-400">{formatDate(c.date)}</span>
              </div>
              <p className="text-sm text-gray-700">{c.text}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-gray-400 mb-6">No comments yet. Be the first!</p>
      )}

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label htmlFor="comment-author" className="block text-sm font-medium text-gray-700 mb-1">
            Name
          </label>
          <input
            id="comment-author"
            type="text"
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
            placeholder="Your name"
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            required
          />
        </div>
        <div>
          <label htmlFor="comment-text" className="block text-sm font-medium text-gray-700 mb-1">
            Comment
          </label>
          <textarea
            id="comment-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Write your comment..."
            rows={3}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
            required
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-colors"
        >
          Post Comment
        </button>
      </form>
    </section>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
