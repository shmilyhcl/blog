import type { ReactNode } from "react";

interface Props {
  children: ReactNode;
}

/** Root layout wrapping every page with Header and Footer. */
export default function Layout({ children }: Props) {
  return (
    <div className="min-h-screen flex flex-col bg-gray-50 text-gray-900">
      <Header />
      <main className="flex-1 max-w-3xl mx-auto w-full px-4 py-8">{children}</main>
      <Footer />
    </div>
  );
}

function Header() {
  return (
    <header className="border-b border-gray-200 bg-white">
      <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
        <a href="/" className="text-xl font-bold text-gray-900 hover:text-blue-600 transition-colors">
          My Blog
        </a>
        <nav className="flex gap-4 text-sm">
          <a href="/" className="text-gray-600 hover:text-blue-600 transition-colors">
            Home
          </a>
          <a href="/tags" className="text-gray-600 hover:text-blue-600 transition-colors">
            Tags
          </a>
          <a href="/categories" className="text-gray-600 hover:text-blue-600 transition-colors">
            Categories
          </a>
          <a href="/rss.xml" className="text-orange-500 hover:text-orange-600 transition-colors">
            RSS
          </a>
        </nav>
      </div>
    </header>
  );
}

function Footer() {
  return (
    <footer className="border-t border-gray-200 bg-white">
      <div className="max-w-3xl mx-auto px-4 py-6 text-center text-sm text-gray-500">
        &copy; {new Date().getFullYear()} My Blog. Built with Next.js &amp; TailwindCSS.
      </div>
    </footer>
  );
}
