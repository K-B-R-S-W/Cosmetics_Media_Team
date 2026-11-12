import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildHealthResponse } from "@/lib/healthContract";
import { createHealthCache } from "@/lib/healthCache";
import { onDemandWorkerEnabled } from "@/lib/onDemandWorker";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const healthCache = createHealthCache(2000);

function json(result) {
  return NextResponse.json(result.body, {
    status: result.statusCode,
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=2, stale-while-revalidate=3",
    },
  });
}

function buildQueue(jobs, runs) {
  const queuedJobs = jobs.filter((row) => row.status === "queued");
  const queuedRuns = runs.filter((row) => row.status === "queued");
  const oldest = [
    ...queuedJobs.map((row) => Date.parse(row.created_at)),
    ...queuedRuns.map((row) => Date.parse(row.started_at)),
  ].filter(Number.isFinite);
  return {
    analysisQueued: queuedJobs.length,
    analysisRunning: jobs.filter((row) => row.status === "running" || row.status === "waiting").length,
    scraperQueued: queuedRuns.length,
    scraperRunning: runs.filter((row) => row.status === "running").length,
    oldestQueuedAt: oldest.length ? new Date(Math.min(...oldest)).toISOString() : null,
  };
}

async function loadHealth() {
  const onDemandWorker = onDemandWorkerEnabled(process.env.NEXT_PUBLIC_ON_DEMAND_WORKER);
  try {
    const supabase = getServerSupabase();
    const [settingsResult, jobsResult, runsResult] = await Promise.all([
      supabase
        .from("settings")
        .select("key, value, updated_at")
        .in("key", ["__system_worker_heartbeat", "__system_deploy_paused"]),
      supabase
        .from("analysis_jobs")
        .select("status, created_at, started_at")
        .in("status", ["queued", "running", "waiting"]),
      supabase
        .from("scraper_runs")
        .select("status, started_at")
        .in("status", ["queued", "running"]),
    ]);
    if (settingsResult.error) return buildHealthResponse({ databaseOk: false, onDemandWorker });
    const rows = settingsResult.data || [];
    const queue = jobsResult.error || runsResult.error
      ? null
      : buildQueue(jobsResult.data || [], runsResult.data || []);
    return buildHealthResponse({
      databaseOk: true,
      heartbeatRow: rows.find((row) => row.key === "__system_worker_heartbeat"),
      pauseValue: rows.find((row) => row.key === "__system_deploy_paused")?.value,
      onDemandWorker,
      queue,
    });
  } catch {
    return buildHealthResponse({ databaseOk: false, onDemandWorker });
  }
}

export async function GET() {
  return json(await healthCache.get(loadHealth));
}
