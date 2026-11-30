import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getItem, updateItem } from "@/lib/trends/items.js";
import { SHORTLIST_WINDOW_DAYS, HARD_CAP_DAYS } from "@/lib/trends/constants.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Shortlist one video.
 *
 * The click returns instantly: the row moves to "shortlisted" with video_status
 * "saving", and the background save updates it asynchronously. If the worker flag
 * is off (before the Fly redeploy) the row is still marked shortlisted so the
 * team's intent is kept; the save is simply not started yet.
 */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const videoId = String(body.videoId || "").trim();
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });

    const supabase = getServerSupabase();
    const existing = await getItem(supabase, videoId);
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const now = new Date();
    const shortlistedAt = existing.shortlisted_at ? new Date(existing.shortlisted_at) : now;
    const expires = new Date(shortlistedAt.getTime() + SHORTLIST_WINDOW_DAYS * 86_400_000);
    const hardCap = new Date(shortlistedAt.getTime() + HARD_CAP_DAYS * 86_400_000);
    const expiresAt = expires < hardCap ? expires : hardCap;

    const row = await updateItem(supabase, videoId, {
      status: "shortlisted",
      shortlisted_at: shortlistedAt.toISOString(),
      // Only claim to be saving when the worker that can do it is deployed.
      video_status: isWorkerEnabled() ? "saving" : existing.video_status || "none",
      expires_at: expiresAt.toISOString(),
    });

    return NextResponse.json({
      item: row,
      saveStarted: isWorkerEnabled(),
      note: isWorkerEnabled()
        ? "Saving the video in the background."
        : "Shortlisted. The saved copy starts after the Trends worker is deployed.",
    });
  } catch (error) {
    return internalError(error, { route: "trends/shortlist" });
  }
}

function isWorkerEnabled() {
  return String(process.env.TRENDS_WORKER_ENABLED || "").toLowerCase() === "true";
}
