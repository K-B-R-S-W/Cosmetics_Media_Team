/**
 * Queueing a Trends job for the SHARED worker, and waking it.
 *
 * The worker claims `scraper_runs` rows by status (no run_type filter) and the
 * deployed branch dispatches `trends_scan` / `trends_video_save` /
 * `trends_cleanup` to `trends.worker`. So a Trends job is:
 *
 *   1. its own row in the table the worker already claims, with a scope key
 *      built by the same helper every competitor route uses;
 *   2. a wake through the one `wakeWorkerSafely` hook Analyzer, Competitor Intel
 *      and Product Intel use (ON_DEMAND_WAKE / FLY_API_TOKEN / FLY_APP_NAME /
 *      FLY_WORKER_MACHINE_ID — no Trends-specific machine or token).
 *
 * TRENDS_WORKER_ENABLED stays the kill switch on the web side: the routes refuse
 * before any write when it is not exactly "true".
 */
import { randomUUID } from "node:crypto";

import { detailsWithScope, scopeKey } from "../runScope.js";
import { wakeWorkerSafely } from "../wakeWorker.js";

export const SCRAPER_RUNS_TABLE = "scraper_runs";

export const TRENDS_SCAN_RUN_TYPE = "trends_scan";
export const TRENDS_VIDEO_SAVE_RUN_TYPE = "trends_video_save";
export const TRENDS_CLEANUP_RUN_TYPE = "trends_cleanup";
export const TRENDS_MUSIC_RUN_TYPE = "trends_music";

/** One music refresh at a time: a second click while one is queued/running is a duplicate. */
export const TRENDS_MUSIC_SCOPE_KEY = scopeKey(TRENDS_MUSIC_RUN_TYPE, "youtube", "all");

/** The one fixed scan scope: a second scan is refused by the partial unique index. */
export const TRENDS_SCAN_SCOPE_KEY = scopeKey(TRENDS_SCAN_RUN_TYPE, "tiktok", "all");

/** One save scope per video, so two clicks cannot download the same file twice. */
export function videoSaveScopeKey(videoId) {
  return scopeKey(TRENDS_VIDEO_SAVE_RUN_TYPE, "tiktok", videoId);
}

function isDuplicate(error) {
  return (
    String(error?.code || "") === "23505"
    || /duplicate key|23505/i.test(String(error?.message || ""))
  );
}

/**
 * Insert one queued `scraper_runs` row for a Trends job.
 *
 * Returns `{ id, error, duplicate }` and never throws: the caller decides what a
 * failed insert means (for a scan, the trend_runs row is cancelled; for a video
 * save, the item is put back the way it was).
 */
export async function insertTrendJob(
  supabase,
  { runType, details, scopeKey: key, source = "frontend_manual_trigger", now = new Date() },
) {
  const id = randomUUID();
  const { error } = await supabase.from(SCRAPER_RUNS_TABLE).insert({
    id,
    platform: "tiktok",
    run_type: runType,
    source,
    status: "queued",
    started_at: now.toISOString(),
    scope_key: key,
    details: detailsWithScope(details, key),
  });
  if (error) return { id, error, duplicate: isDuplicate(error) };
  return { id, error: null, duplicate: false };
}

/**
 * Map a `wakeWorkerSafely` result to the shape the scan response and the banner
 * use. Pure, so every outcome is unit-testable without a Fly call.
 */
export function describeTrendWake(result = {}) {
  const provider = result.provider || "off";
  // A thrown/refused wake must keep its real reason even when the provider is
  // unknown or off: the enqueue response is the only place the operator sees it.
  if (result.error) {
    return {
      enabled: true,
      provider,
      started: false,
      already_running: false,
      reason: "failed",
      message: String(result.error),
    };
  }
  if (provider === "off") {
    return {
      enabled: false,
      provider: "off",
      started: false,
      already_running: false,
      reason: "disabled",
      message:
        "Automatic start-up is off, so the scan waits for a worker to be started by hand.",
    };
  }
  if (result.started && result.alreadyStarted) {
    return {
      enabled: true,
      provider,
      started: true,
      already_running: true,
      reason: "already_running",
      message: "The worker was already running.",
    };
  }
  if (result.started) {
    return {
      enabled: true,
      provider,
      started: true,
      already_running: false,
      reason: "started",
      message: "Worker start requested.",
    };
  }
  return {
    enabled: true,
    provider,
    started: false,
    already_running: false,
    reason: "failed",
    message: String(result.reason || "The worker did not start."),
  };
}

/**
 * Wake the one worker for a queued Trends job. Never throws: a failed wake must
 * not fail the enqueue, the row stays queued and the UI shows the real reason.
 */
export async function wakeTrendWorker({
  source,
  runId,
  wake = wakeWorkerSafely,
  logger = console,
}) {
  try {
    const result = await wake({ source, runId, logger });
    return describeTrendWake(result || {});
  } catch (error) {
    return describeTrendWake({ provider: "off", error: error instanceof Error ? error.message : String(error) });
  }
}

/** Close the queued scraper_runs row(s) that point at one trend run. */
export async function closeTrendRunJobs(supabase, trendRunId, { message, now = new Date() } = {}) {
  const { data, error } = await supabase
    .from(SCRAPER_RUNS_TABLE)
    .select("id,run_type,status,details")
    .eq("run_type", TRENDS_SCAN_RUN_TYPE)
    .in("status", ["queued", "running"])
    .limit(50);
  if (error) return 0;
  const ids = (data || [])
    .filter((row) => String((row.details || {}).trend_run_id || "") === String(trendRunId))
    .map((row) => row.id);
  let closed = 0;
  for (const id of ids) {
    const { error: updateError } = await supabase
      .from(SCRAPER_RUNS_TABLE)
      .update({
        status: "cancelled",
        error_msg: message || "Cancelled",
        finished_at: now.toISOString(),
      })
      .eq("id", id)
      .in("status", ["queued", "running"]);
    if (!updateError) closed += 1;
  }
  return closed;
}
