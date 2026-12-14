import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { trendsWorkerEnabled } from "@/lib/trends/jobs.js";
import {
  TRENDS_MUSIC_RUN_TYPE,
  TRENDS_MUSIC_SCOPE_KEY,
  insertTrendJob,
  wakeTrendWorker,
} from "@/lib/trends/queue.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Queue one music refresh for the shared worker and wake it. It uses YouTube's free
 * quota and no Apify credits, so there is no confirm step. A second click while one is
 * queued or running is a duplicate and starts nothing.
 */
export async function POST() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!trendsWorkerEnabled()) {
      return NextResponse.json(
        { error: "Trends background jobs are not switched on in this deployment yet." },
        { status: 503 },
      );
    }
    const supabase = getServerSupabase();
    const job = await insertTrendJob(supabase, {
      runType: TRENDS_MUSIC_RUN_TYPE,
      scopeKey: TRENDS_MUSIC_SCOPE_KEY,
      details: { requested_by: user.email || null },
    });
    if (job.duplicate) {
      return NextResponse.json({ queued: false, alreadyRunning: true, note: "Music is already refreshing." });
    }
    if (job.error) {
      return NextResponse.json({ error: "Could not start the refresh. Try again." }, { status: 500 });
    }
    const wake = await wakeTrendWorker({ source: "trends-music", runId: job.id });
    return NextResponse.json({ queued: true, runId: job.id, wake });
  } catch (error) {
    return internalError(error, { route: "trends/music/refresh" });
  }
}
