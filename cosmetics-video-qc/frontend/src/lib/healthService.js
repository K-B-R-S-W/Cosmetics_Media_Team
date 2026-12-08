import { getServerSupabase } from "@/lib/supabaseServer";
import { buildHealthResponse } from "@/lib/healthContract";
import { onDemandWakeWarning, onDemandWorkerActive } from "@/lib/onDemandWorker";
import { WAKE_ATTEMPT_PREFIX, wakeLimitReached } from "@/lib/wakeAttemptStore";

const wakeWarning = onDemandWakeWarning(process.env);
if (wakeWarning) console.warn(`[health] ${wakeWarning}`);

// The unauthenticated endpoint only exposes what an uptime monitor needs.
export const PUBLIC_HEALTH_KEYS = [
  "version",
  "status",
  "reason",
  "worker",
  "deployPaused",
  "heartbeatFreshness",
  "timestamp",
];

export function publicHealthBody(body = {}) {
  const publicBody = {};
  for (const key of PUBLIC_HEALTH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) publicBody[key] = body[key];
  }
  return publicBody;
}

/**
 * The queue summary the health contract exposes.
 *
 * RUN 11 / F-22: a competitor progress check is work the same worker runs inline,
 * so it is counted here too. Without it the badge said "nothing queued" while a
 * check was waiting, and the on-demand standby decision could treat a live check
 * as idle. ``checkQueued``/``checkRunning`` are additive; ``queuedTotal`` and
 * ``runningTotal`` are the sums the standby decision reads.
 */
export function buildQueue(jobs, runs, checks = [], productIntelJobs = []) {
  const queuedJobs = jobs.filter((row) => row.status === "queued");
  const queuedRuns = runs.filter((row) => row.status === "queued");
  const queuedChecks = checks.filter((row) => row.status === "queued");
  const runningJobs = jobs.filter((row) => row.status === "running" || row.status === "waiting");
  const runningRuns = runs.filter((row) => row.status === "running");
  const runningChecks = checks.filter((row) => row.status === "running");
  // CHECKPOINT 17: one worker also claims product_intel_scan_jobs. Counting it
  // here is what turns the badge from Standby to Running for a store scan and
  // keeps the standby decision from treating live work as idle.
  const queuedProductIntel = productIntelJobs.filter((row) => row.status === "queued");
  const runningProductIntel = productIntelJobs.filter((row) => row.status === "running");
  const oldest = [
    ...queuedJobs.map((row) => Date.parse(row.created_at)),
    ...queuedRuns.map((row) => Date.parse(row.started_at)),
    ...queuedChecks.map((row) => Date.parse(row.created_at || row.started_at)),
    ...queuedProductIntel.map((row) => Date.parse(row.created_at || row.started_at)),
  ].filter(Number.isFinite);
  const queuedTotal =
    queuedJobs.length + queuedRuns.length + queuedChecks.length + queuedProductIntel.length;
  const runningTotal =
    runningJobs.length + runningRuns.length + runningChecks.length + runningProductIntel.length;
  return {
    analysisQueued: queuedJobs.length,
    analysisRunning: runningJobs.length,
    scraperQueued: queuedRuns.length,
    scraperRunning: runningRuns.length,
    checkQueued: queuedChecks.length,
    checkRunning: runningChecks.length,
    productIntelQueued: queuedProductIntel.length,
    productIntelRunning: runningProductIntel.length,
    queuedTotal,
    runningTotal,
    oldestQueuedAt: oldest.length ? new Date(Math.min(...oldest)).toISOString() : null,
  };
}

/** The full signed-in health payload for /api/health/detail and the sidebar. */
export async function loadHealth() {
  const onDemandWorker = onDemandWorkerActive(process.env);
  try {
    const supabase = getServerSupabase();
    const [settingsResult, jobsResult, runsResult, checksResult, productIntelResult, attemptsResult] =
      await Promise.all([
        supabase
          .from("settings")
          .select("key, value, updated_at")
          .in("key", [
            "__system_worker_heartbeat",
            "__system_deploy_paused",
            "__system_prediction_checkpoint_cron",
          ]),
        supabase
          .from("analysis_jobs")
          .select("id, status, created_at, started_at")
          .in("status", ["queued", "running", "waiting"]),
        supabase
          .from("scraper_runs")
          .select("id, status, started_at")
          .in("status", ["queued", "running"]),
        // RUN 11 / F-22: the third queue the worker runs inline.
        //
        // CHECKPOINT 16: this selected `created_at`, which competitor_check_runs does
        // NOT have (supabase_schema.sql declares started_at and no created_at). Every
        // poll of /api/health/detail therefore came back 42703 / 400, which set
        // `checksResult.error` and threw away the whole queue summary — so the sidebar
        // badge lost its queued/running count. The column list is now exactly the
        // columns the table has; `buildQueue` already reads
        // `row.created_at || row.started_at`, so dropping the absent column changes
        // nothing else. A static test pins this select so it cannot come back.
        supabase
          .from("competitor_check_runs")
          .select("id, status, started_at")
          .in("status", ["queued", "running"]),
        // CHECKPOINT 17: the fourth queue, claimed by the same worker when the
        // other three are empty. Product Intel store scans can run for 90 minutes,
        // so leaving them out made the badge say Standby while a store was read.
        supabase
          .from("product_intel_scan_jobs")
          .select("id, status, created_at, started_at")
          .in("status", ["queued", "running"]),
        supabase
          .from("settings")
          .select("key")
          .like("key", `${WAKE_ATTEMPT_PREFIX}%`),
      ]);
    if (settingsResult.error) return buildHealthResponse({ databaseOk: false, onDemandWorker });
    const rows = settingsResult.data || [];
    const jobs = jobsResult.data || [];
    const runs = runsResult.data || [];
    const checks = checksResult.data || [];
    const productIntelJobs = productIntelResult.data || [];
    const queue = jobsResult.error || runsResult.error || checksResult.error || productIntelResult.error
      ? null
      : buildQueue(jobs, runs, checks, productIntelJobs);
    const wakeLimitHit = !attemptsResult.error && wakeLimitReached({
      attemptKeys: (attemptsResult.data || []).map((row) => row.key),
      queuedJobIds: jobs.filter((row) => row.status === "queued").map((row) => row.id),
      queuedRunIds: runs.filter((row) => row.status === "queued").map((row) => row.id),
    });
    const checkpointCronRow = rows.find((row) => row.key === "__system_prediction_checkpoint_cron");
    const checkpointScheduler = checkpointCronRow && checkpointCronRow.value && typeof checkpointCronRow.value === "object"
      ? {
          installed: true,
          lastTickAt: checkpointCronRow.value.last_tick_at || checkpointCronRow.updated_at || null,
          lastCronRunAt: checkpointCronRow.value.last_cron_run_at || null,
          lastWakeAttempted: Boolean(checkpointCronRow.value.last_wake_attempted),
          lastWakeOk: checkpointCronRow.value.last_wake_ok ?? null,
          lastWakeReason: checkpointCronRow.value.last_wake_reason || null,
        }
      : null;

    return buildHealthResponse({
      databaseOk: true,
      heartbeatRow: rows.find((row) => row.key === "__system_worker_heartbeat"),
      pauseValue: rows.find((row) => row.key === "__system_deploy_paused")?.value,
      onDemandWorker,
      queue,
      wakeLimitReached: wakeLimitHit,
      wakeWarning,
      checkpointScheduler,
    });
  } catch {
    return buildHealthResponse({ databaseOk: false, onDemandWorker, wakeWarning });
  }
}
