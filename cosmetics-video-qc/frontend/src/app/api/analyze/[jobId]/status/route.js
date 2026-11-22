import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { onDemandWorkerActive } from "@/lib/onDemandWorker";
import { isUuid } from "@/lib/ids";
import { wakeIfStaleQueue } from "@/lib/staleQueueWake";
import { createSupabaseWakeAttemptStore } from "@/lib/wakeAttemptStore";
import { hasFreshWorkerHeartbeat } from "@/lib/workerHeartbeat";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  Pragma: "no-cache",
  Expires: "0",
};

export async function GET(request, { params }) {
  try {
    const { jobId } = await params;
    if (!isUuid(jobId)) {
      return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
    }

    const supabase = getServerSupabase();
    const { data: job, error } = await supabase
      .from("analysis_jobs")
      .select("id, video_id, status, current_stage, progress_pct, created_at, started_at, completed_at, heartbeat_at, error_message, target_platforms")
      .eq("id", jobId)
      .single();

    if (error || !job) {
      if (error) return internalError(error, { route: "analyze/[jobId]/status" });
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const onDemandWorker = onDemandWorkerActive(process.env);
    await wakeIfStaleQueue({
      enabled: onDemandWorker,
      status: job.status,
      queuedAt: job.created_at,
      source: "analyze-stale",
      id: job.id,
      attemptStore: createSupabaseWakeAttemptStore(supabase),
      isHeartbeatFresh: () => hasFreshWorkerHeartbeat(supabase),
    });

    return NextResponse.json(
      {
        jobId: job.id,
        videoId: job.video_id,
        status: job.status,
        currentStage: job.current_stage,
        progressPct: job.progress_pct ?? 0,
        createdAt: job.created_at,
        onDemandWorker,
        startedAt: job.started_at,
        completedAt: job.completed_at,
        heartbeatAt: job.heartbeat_at,
        error: job.error_message,
        targetPlatforms: job.target_platforms,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    return internalError(err, { route: "analyze/jobId/status" });
  }
}
