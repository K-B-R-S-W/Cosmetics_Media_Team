import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getItem, updateItem } from "@/lib/trends/items.js";
import { withCoverUrl } from "@/lib/trends/covers.js";
import { SHORTLIST_WINDOW_DAYS, HARD_CAP_DAYS, VIDEO_STATUS } from "@/lib/trends/constants.js";
import { trendsWorkerEnabled } from "@/lib/trends/jobs.js";
import {
  TRENDS_VIDEO_SAVE_RUN_TYPE,
  insertTrendJob,
  videoSaveScopeKey,
  wakeTrendWorker,
} from "@/lib/trends/queue.js";
import { presignGet } from "@/lib/s3Server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COVERS = { presign: (key, ttl) => presignGet(key, ttl) };

/**
 * Re-download an expired video, starting a fresh 30/60-day cycle.
 *
 * Allowed only for an item that was shortlisted and whose video expired. The link
 * to the original post must still be present; the background job decides whether
 * the post is still online and marks the row "failed" if it is not.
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
    const item = await getItem(supabase, videoId);
    if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

    if (item.status !== "shortlisted") {
      return NextResponse.json(
        { error: "Only a shortlisted item can be downloaded again" },
        { status: 409 },
      );
    }
    if (item.video_status !== VIDEO_STATUS.EXPIRED && item.video_status !== VIDEO_STATUS.FAILED) {
      return NextResponse.json(
        { error: "This video has not expired", videoStatus: item.video_status },
        { status: 409 },
      );
    }
    if (!item.link) {
      return NextResponse.json(
        { error: "The original post link is missing, so it cannot be downloaded again" },
        { status: 409 },
      );
    }

    const now = new Date();
    const expires = new Date(now.getTime() + SHORTLIST_WINDOW_DAYS * 86_400_000);
    const hardCap = new Date(new Date(item.shortlisted_at || now).getTime() + HARD_CAP_DAYS * 86_400_000);
    const expiresAt = expires < hardCap ? expires : hardCap;

    const previousVideoStatus = item.video_status;
    const row = await updateItem(supabase, videoId, {
      video_status: "saving",
      shortlisted_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
    });

    // Same two rows + wake as a scan: a queued trends_video_save row is what the
    // shared worker claims. A duplicate means a save is already in flight.
    const job = await insertTrendJob(supabase, {
      runType: TRENDS_VIDEO_SAVE_RUN_TYPE,
      scopeKey: videoSaveScopeKey(videoId),
      details: { video_id: videoId, video_url: item.link || "" },
    });
    if (job.error && !job.duplicate) {
      const reverted = await updateItem(supabase, videoId, {
        video_status: previousVideoStatus,
      }).catch(() => null);
      return NextResponse.json(
        {
          error: "Could not start the video download. Try again.",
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
      note: "Downloading the video again in the background.",
      wake,
    });
  } catch (error) {
    return internalError(error, { route: "trends/video/retry" });
  }
}
