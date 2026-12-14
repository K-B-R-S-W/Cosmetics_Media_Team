import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getSong, setSongShortlisted } from "@/lib/trends/musicDb.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

async function readVideoId(request) {
  const body = await request.json().catch(() => ({}));
  return String(body.videoId || "").trim();
}

/** Shortlist a song. Instant: there is no file to save (it plays from YouTube). */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const videoId = await readVideoId(request);
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });
    const supabase = getServerSupabase();
    if (!(await getSong(supabase, videoId))) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const item = await setSongShortlisted(supabase, videoId, true);
    return NextResponse.json({ item, note: "Song shortlisted." });
  } catch (error) {
    return internalError(error, { route: "trends/music/shortlist" });
  }
}

/** Remove a song from the Shortlist. The row stays; it only goes back to "new". */
export async function DELETE(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const videoId = await readVideoId(request);
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });
    const supabase = getServerSupabase();
    if (!(await getSong(supabase, videoId))) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const item = await setSongShortlisted(supabase, videoId, false);
    return NextResponse.json({ item, note: "Removed from the Shortlist." });
  } catch (error) {
    return internalError(error, { route: "trends/music/shortlist" });
  }
}
