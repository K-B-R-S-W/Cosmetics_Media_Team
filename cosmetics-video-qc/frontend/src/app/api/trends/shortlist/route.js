import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getItem, updateItem } from "@/lib/trends/items.js";
import { withCoverUrl } from "@/lib/trends/covers.js";
import { SHORTLIST_WINDOW_DAYS, HARD_CAP_DAYS, VIDEO_STATUS } from "@/lib/trends/constants.js";
import { platformOf } from "@/lib/trends/list.js";
import { trendsWorkerEnabled } from "@/lib/trends/jobs.js";
import {
  TRENDS_VIDEO_SAVE_RUN_TYPE,
  insertTrendJob,
  videoSaveScopeKey,
  wakeTrendWorker,
} from "@/lib/trends/queue.js";
import { deleteTrendsVideoObject, presignGet } from "@/lib/s3Server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COVERS = { presign: (key, ttl) => presignGet(key, ttl) };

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

    if (!trendsWorkerEnabled()) {
      return NextResponse.json(
        { error: "Trends saving is not switched on in this deployment yet." },
        { status: 503 },
      );
    }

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

    // A YouTube reel plays from YouTube's own embed: nothing to download, store or
    // pay for, so it is shortlisted without a save job. TikTok, Instagram and Facebook
    // reels are saved to storage by the worker (30-day expiry).
    if (platformOf(existing) === "youtube") {
      const embedRow = await updateItem(supabase, videoId, {
        status: "shortlisted",
        shortlisted_at: shortlistedAt.toISOString(),
        video_status: VIDEO_STATUS.EMBED,
        expires_at: null,
      });
      return NextResponse.json({
        item: await withCoverUrl(embedRow, COVERS),
        saveStarted: false,
        note: "Shortlisted. This reel plays from its original platform.",
      });
    }

    const previousVideoStatus = existing.video_status || VIDEO_STATUS.NONE;
    const row = await updateItem(supabase, videoId, {
      status: "shortlisted",
      shortlisted_at: shortlistedAt.toISOString(),
      video_status: "saving",
      expires_at: expiresAt.toISOString(),
    });

    // The worker does the download, exactly like a scan: its own queue row plus
    // the one shared wake. A duplicate scope key means a save is already queued
    // or running for this video, which is the intended state, not an error.
    const job = await insertTrendJob(supabase, {
      runType: TRENDS_VIDEO_SAVE_RUN_TYPE,
      scopeKey: videoSaveScopeKey(videoId),
      details: { video_id: videoId, video_url: existing.link || "" },
    });
    if (job.error && !job.duplicate) {
      // Do not leave the row saying "saving" with no job behind it.
      const reverted = await updateItem(supabase, videoId, {
        video_status: previousVideoStatus,
      }).catch(() => null);
      return NextResponse.json(
        {
          error: "Could not start the video save. Try again.",
          item: await withCoverUrl(reverted || row, COVERS),
        },
        { status: 500 },
      );
    }
    const wake = job.duplicate
      ? null
      : await wakeTrendWorker({ source: "trends-video-save", runId: job.id });

    return NextResponse.json({
      item: await withCoverUrl(row, COVERS),
      saveStarted: true,
      note: "Saving the video in the background.",
      wake,
    });
  } catch (error) {
    return internalError(error, { route: "trends/shortlist" });
  }
}

/**
 * Un-shortlist one video (the owner's single approved deletion).
 *
 * Exactly two effects, in this order:
 *   1. delete the stored object under trends/videos/ through the guarded helper
 *      (a key outside that prefix is refused, so a cover, an upload, a report or a
 *      competitor object can never be removed from here);
 *   2. clear the video fields and put the row back to "new".
 *
 * The note and the format tag are kept on purpose — the team's thinking about how
 * to adapt the reel survives it going back to Latest Trends. The row itself, its
 * cover and its metrics are never deleted.
 */
export async function DELETE(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const videoId = String(body.videoId || "").trim();
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });

    const supabase = getServerSupabase();
    const existing = await getItem(supabase, videoId);
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    let videoDeleted = false;
    const key = String(existing.video_key || "");
    if (key) {
      const result = await deleteTrendsVideoObject(key).catch(() => ({ ok: false }));
      if (!result.ok) {
        // The prefix guard or a storage outage: report it and change nothing, so the
        // row never claims "no video" while an object is still there.
        return NextResponse.json(
          { error: "The saved video could not be removed. Try again." },
          { status: 502 },
        );
      }
      videoDeleted = true;
    }

    const row = await updateItem(supabase, videoId, {
      status: "new",
      video_status: VIDEO_STATUS.NONE,
      video_key: null,
      expires_at: null,
      shortlisted_at: null,
      last_played_at: null,
    });

    return NextResponse.json({
      item: await withCoverUrl(row, COVERS),
      videoDeleted,
      note: "Removed from the Shortlist. The reel is back in Latest Trends.",
    });
  } catch (error) {
    return internalError(error, { route: "trends/shortlist" });
  }
}
