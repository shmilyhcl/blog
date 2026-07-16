import type { ReactNode } from "react";
import "./globals.css";

/** Root layout — TailwindCSS import and base HTML shell. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="alternate" type="application/rss+xml" title="RSS Feed" href="/rss.xml" />
        <title>My Blog</title>
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
