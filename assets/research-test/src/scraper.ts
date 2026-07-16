/**
 * Web scraper: fetches a URL and converts HTML to Markdown.
 * Uses the built-in fetch API and turndown for HTML→MD conversion.
 */

import TurndownService from "turndown";

/**
 * Extract a meaningful title from HTML content.
 * Falls back to the URL hostname if no title tag is found.
 */
function extractTitle(html: string, url: string): string {
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch && titleMatch[1].trim()) {
    return titleMatch[1].trim();
  }
  // Fallback: use the URL path
  try {
    const urlObj = new URL(url);
    const path = urlObj.pathname.replace(/\/+$/, "");
    return path.split("/").pop() || urlObj.hostname;
  } catch {
    return url;
  }
}

/**
 * Fetch a URL and convert the HTML response to Markdown.
 * Returns the extracted title and markdown content.
 */
export async function scrapeUrl(url: string): Promise<{
  title: string;
  content: string;
}> {
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; KnowledgeBaseBot/1.0; +http://localhost)",
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    throw new Error(
      `Expected HTML content but got: ${contentType || "unknown"}`
    );
  }

  const html = await response.text();

  // Extract body content to avoid converting nav/footer/script noise
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const bodyContent = bodyMatch
    ? bodyMatch[1]
    : html;

  // Remove script and style elements before conversion
  const cleaned = bodyContent
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "");

  const turndownService = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  });

  // Add rule to skip common non-content elements
  turndownService.addRule("removeNonContent", {
    filter: ["header", "aside", "iframe", "noscript", "form"],
    replacement: () => "",
  });

  const markdown = turndownService.turndown(cleaned);
  const title = extractTitle(html, url);

  return { title, content: markdown };
}
