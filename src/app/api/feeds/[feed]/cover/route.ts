import { NextRequest, NextResponse } from "next/server";
import { canViewFeed, listFeedItems } from "@/lib/feeds";
import { getSession } from "@/lib/auth";
import { thumbUrl, withThumbs } from "@/lib/thumbs";

export const dynamic = "force-dynamic";

// A random item to use as the feed's cover on the home screen, plus how many
// items the feed holds.
export async function GET(
  _req: NextRequest,
  { params }: { params: { feed: string } }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const feed = params.feed;
  if (!(await canViewFeed(session, feed))) {
    return NextResponse.json({ error: "Not found" }, { status: 403 });
  }
  const items = await listFeedItems(feed);
  // Prefer items that have a thumbnail: they show instantly.
  const thumbed = await withThumbs(items);
  const pool = thumbed.length ? thumbed : items;
  const pick = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  return NextResponse.json({
    count: items.length,
    cover: pick && {
      type: pick.type,
      thumb: thumbed.length ? thumbUrl(feed, pick.path) : null,
      src: `/api/media/${encodeURIComponent(feed)}/${pick.path
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`,
    },
  });
}
