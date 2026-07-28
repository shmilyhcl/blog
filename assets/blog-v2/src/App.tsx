import { useMemo, useState } from "react";
import { Header } from "./components/Header/Header.tsx";
import { PostList } from "./components/PostList/PostList.tsx";
import { PostDetail } from "./components/PostDetail/PostDetail.tsx";
import { Sidebar } from "./components/Sidebar/Sidebar.tsx";
import { loadPosts, getAllTags, searchPosts, filterByTag } from "./utils/posts.ts";
import { useDebounce } from "./hooks/useDebounce.ts";
import "./App.css";

export default function App() {
  const allPosts = useMemo(() => loadPosts(), []);
  const allTags = useMemo(() => getAllTags(allPosts), [allPosts]);

  const [searchQuery, setSearchQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);

  const debouncedQuery = useDebounce(searchQuery, 200);

  // Filter & search pipeline
  const filteredPosts = useMemo(() => {
    let result = allPosts;
    result = filterByTag(result, activeTag);
    result = searchPosts(result, debouncedQuery);
    return result;
  }, [allPosts, activeTag, debouncedQuery]);

  // Currently selected post for detail view
  const selectedPost = useMemo(
    () => (selectedSlug ? allPosts.find(p => p.slug === selectedSlug) ?? null : null),
    [allPosts, selectedSlug],
  );

  const handlePostClick = (slug: string) => {
    setSelectedSlug(slug);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleBack = () => {
    setSelectedSlug(null);
  };

  const handleLogoClick = () => {
    setSelectedSlug(null);
    setSearchQuery("");
    setActiveTag(null);
  };

  return (
    <div className="app">
      <Header
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onLogoClick={handleLogoClick}
      />

      <main className="app__main">
        {selectedPost ? (
          <div className="fade-in">
            <PostDetail post={selectedPost} onBack={handleBack} />
          </div>
        ) : (
          <div className="app__layout fade-in">
            <div className="app__content">
              <PostList posts={filteredPosts} onPostClick={handlePostClick} />
            </div>
            <Sidebar
              tags={allTags}
              activeTag={activeTag}
              onTagClick={setActiveTag}
              totalPosts={allPosts.length}
              filteredCount={filteredPosts.length}
            />
          </div>
        )}
      </main>
    </div>
  );
}
