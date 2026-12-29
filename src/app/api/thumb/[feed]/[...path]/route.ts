import { NextRequest } from "next/server";
import fs from "fs/promises";
import { getSession } from "@/lib/auth";
import { canViewFeed, resolveMediaPath } from "@/lib/feeds";
import { findThumb, requestThumb } from "@/lib/thumbs";

export const dynamic = "force-dynamic";

// A small preview of a media file. If there isn't one yet it is queued and this
// answers 404 straight away; the page then shows the file itself.
export async function GET(
  _req: NextRequest,
  { params }: { params: { feed: string; path: string[] } }
) {
  const noStore = { "Cache-Control": "no-store" };
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401, headers: noStore });
  if (!(await canViewFeed(session, params.feed))) {
    return new Response("Not found", { status: 403, headers: noStore });
  }
  const itemPath = params.path.join("/");
  const abs = await resolveMediaPath(params.feed, itemPath);
  if (!abs) return new Response("Forbidden", { status: 403, headers: noStore });

  const file = await findThumb(abs);
  if (!file) {
    requestThumb(params.feed, itemPath);
    return new Response("Not ready", { status: 404, headers: noStore });
  }
  return new Response(await fs.readFile(file), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" },
  });
}
