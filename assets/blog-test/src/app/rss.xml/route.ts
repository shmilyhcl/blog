import { generateRssFeed } from "@/lib/rss";

export const dynamic = "force-static";

export async function GET() {
  const xml = await generateRssFeed();

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
    },
  });
}
