import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getItem, updateItem } from "@/lib/trends/items.js";
import { presignGet, objectExists } from "@/lib/s3Server";
import { PLAY_RESET_DAYS, HARD_CAP_DAYS, VIDEO_STATUS } from "@/lib/trends/constants.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Return a presigned URL for the saved copy.
 *
 * Playback must not wait on bookkeeping, so the expiry reset is fired without
 * being awaited and any failure there is swallowed: the URL is already valid for
 * the whole playback window. The reset is capped at shortlist + 60 days.
 */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const videoId = String(body.videoId || "").trim();
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });

    const supabase = getServerSupabase();
    const item = await getItem(supabase, videoId);
    if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

    if (item.video_status !== VIDEO_STATUS.SAVED || !item.video_key) {
      return NextResponse.json(
        { error: "No saved video for this item", videoStatus: item.video_status || "none" },
        { status: 409 },
      );
    }

    const exists = await objectExists(item.video_key).catch(() => false);
    if (!exists) {
      // The object is gone (lifecycle or a manual sweep): reflect it, do not 500.
      await updateItem(supabase, videoId, { video_status: VIDEO_STATUS.EXPIRED }).catch(() => {});
      return NextResponse.json(
        { error: "The saved video has expired", videoStatus: VIDEO_STATUS.EXPIRED },
        { status: 409 },
      );
    }

    const url = await presignGet(item.video_key, 3600);

    // Fire and forget: the response does not wait for this write.
    recordPlay(supabase, item).catch(() => {});

    return NextResponse.json({ url, videoStatus: VIDEO_STATUS.SAVED });
  } catch (error) {
    return internalError(error, { route: "trends/play" });
  }
}

async function recordPlay(supabase, item) {
  const now = new Date();
  const shortlistedAt = item.shortlisted_at ? new Date(item.shortlisted_at) : now;
  const hardCap = new Date(shortlistedAt.getTime() + HARD_CAP_DAYS * 86_400_000);
  const candidate = new Date(now.getTime() + PLAY_RESET_DAYS * 86_400_000);
  const expiresAt = candidate < hardCap ? candidate : hardCap;
  await updateItem(supabase, item.video_id, {
    last_played_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
  });
}
