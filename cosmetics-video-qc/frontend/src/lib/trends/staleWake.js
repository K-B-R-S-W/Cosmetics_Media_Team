/**
 * Re-wake a Trends job whose queued row never left the queue.
 *
 * Trends used to wake the worker only once, at enqueue. If that Fly start was
 * refused because the Machine was still stopping after a hard kill, the row sat
 * queued with no retry. This is the same guarded re-wake Analyzer, Competitor
 * Intel and Product Intel already use: 30 s stale window, 3 attempts, 30 s
 * spacing, a live-heartbeat skip, and a bounded wait so a status read can never
 * hang on a slow Fly API.
 *
 * The caller supplies the Supabase client. Every failure is swallowed: a wake is
 * best-effort and must never break the response.
 */
import { STALE_QUEUE_WAKE_MS, wakeIfStaleQueue } from "../staleQueueWake.js";
import {
  WAKE_LIMIT_MESSAGE,
  createSupabaseWakeAttemptStore,
} from "../wakeAttemptStore.js";
import { hasFreshWorkerHeartbeat } from "../workerHeartbeat.js";
import { wakeWorkerSafely } from "../wakeWorker.js";
import { describeTrendWake } from "./queue.js";

export const TREND_SCAN_STALE_SOURCE = "trends-scan-stale";
export const TREND_VIDEO_SAVE_STALE_SOURCE = "trends-video-save-stale";

/** The GET response budget. A stale queue read may spend at most this long. */
export const STALE_WAKE_TIMEOUT_MS = 1800;
const FLY_WAKE_TIMEOUT_MS = 1200;

/**
 * The queue time of a queued row, or null when the row is not queued.
 *
 * `trend_runs` uses `created_at`; a `scraper_runs` job uses `started_at` as its
 * queue time (the enqueue writes it before any worker claims it).
 */
export function staleQueuedAt(row) {
  if (!row || String(row.status || "") !== "queued") return null;
  const raw = row.created_at || row.started_at;
  const value = Date.parse(String(raw || ""));
  return Number.isFinite(value) ? new Date(value).toISOString() : null;
}

export function isStaleQueuedRow(row, now = Date.now()) {
  const queuedAt = staleQueuedAt(row);
  if (!queuedAt) return false;
  return now - Date.parse(queuedAt) > STALE_QUEUE_WAKE_MS;
}

/** Map a `wakeIfStaleQueue` result to the banner's wake shape, or null. */
export function describeStaleWake(result) {
  if (!result) return null;

  if (result.reason === "wake_limit_reached") {
    return {
      enabled: true,
      provider: "fly",
      started: false,
      already_running: false,
      reason: "wake_limit_reached",
      message: WAKE_LIMIT_MESSAGE,
    };
  }

  // Nothing was attempted: fresh heartbeat, fresh queue row, or no id.
  if (
    result.reason === "not_stale"
    || result.reason === "heartbeat_fresh"
    || result.reason === "missing_row_id"
  ) {
    return null;
  }

  if (result.reason === "timeout") {
    return describeTrendWake({
      provider: "fly",
      error: result.error || "The worker wake timed out.",
    });
  }

  if (result.reason === "wake_spacing") {
    return {
      enabled: true,
      provider: "fly",
      started: false,
      already_running: false,
      reason: "failed",
      message: "The worker was woken recently; waiting before the next attempt.",
    };
  }

  if (result.reason === "attempt_store_error") {
    return describeTrendWake({
      provider: "fly",
      error: result.error || "The wake attempt could not be recorded.",
    });
  }

  if (result.error) return describeTrendWake({ provider: "fly", error: result.error });
  if (result.woken) return describeTrendWake(result.result || {});
  return null;
}

async function guardedWake(wakeFn, args, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      wakeFn(args),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The worker wake timed out.")),
          Math.max(1, Number(timeoutMs) || STALE_WAKE_TIMEOUT_MS),
        );
      }),
    ]);
  } catch (error) {
    return {
      woken: false,
      reason: "timeout",
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function defaultWake({ source, id }) {
  return wakeWorkerSafely({
    source,
    runId: id,
    timeoutMs: STALE_WAKE_TIMEOUT_MS,
    flyTimeoutMs: FLY_WAKE_TIMEOUT_MS,
  });
}

/**
 * Re-wake the worker for the active scan when its row is still queued and stale.
 *
 * Returns the banner-shaped wake result, or null when no attempt was made.
 */
export async function rewakeStaleTrendScan({
  supabase,
  active,
  now = Date.now(),
  enabled = true,
  wakeIfStale = wakeIfStaleQueue,
  attemptStore = null,
  isHeartbeatFresh = null,
  wake = defaultWake,
  timeoutMs = STALE_WAKE_TIMEOUT_MS,
  logger = console,
} = {}) {
  try {
    if (!enabled || !active?.id || !isStaleQueuedRow(active, now)) return null;

    const store = attemptStore || createSupabaseWakeAttemptStore(supabase);
    const result = await guardedWake(
      wakeIfStale,
      {
        enabled: true,
        status: "queued",
        queuedAt: staleQueuedAt(active),
        source: TREND_SCAN_STALE_SOURCE,
        id: String(active.id),
        now,
        wake,
        attemptStore: store,
        isHeartbeatFresh: isHeartbeatFresh || (() => hasFreshWorkerHeartbeat(supabase)),
        logger,
      },
      timeoutMs,
    );
    return describeStaleWake(result);
  } catch (error) {
    logger.warn?.(
      `trends stale scan wake failed: ${error instanceof Error ? error.message : error}`,
    );
    return null;
  }
}

/**
 * Re-wake one stale queued video-save job for an item the page still shows as
 * `saving`. One attempt per read is enough: there is one worker and one wake.
 */
export async function rewakeStaleTrendVideoSaves({
  supabase,
  videoIds = [],
  now = Date.now(),
  enabled = true,
  wakeIfStale = wakeIfStaleQueue,
  attemptStore = null,
  isHeartbeatFresh = null,
  wake = defaultWake,
  timeoutMs = STALE_WAKE_TIMEOUT_MS,
  logger = console,
} = {}) {
  try {
    const wanted = new Set(
      (videoIds || []).map((id) => String(id || "")).filter(Boolean),
    );
    if (!enabled || wanted.size === 0) return null;

    const { data, error } = await supabase
      .from("scraper_runs")
      .select("id,run_type,status,started_at,details")
      .eq("run_type", "trends_video_save")
      .eq("status", "queued")
      .limit(50);
    if (error) return null;

    for (const job of data || []) {
      const videoId = String(job?.details?.video_id || "");
      if (!wanted.has(videoId)) continue;
      if (!isStaleQueuedRow({ status: job?.status, started_at: job?.started_at }, now)) {
        continue;
      }

      const store = attemptStore || createSupabaseWakeAttemptStore(supabase);
      const result = await guardedWake(
        wakeIfStale,
        {
          enabled: true,
          status: "queued",
          queuedAt: staleQueuedAt({ status: job?.status, started_at: job?.started_at }),
          source: TREND_VIDEO_SAVE_STALE_SOURCE,
          id: String(job.id),
          now,
          wake,
          attemptStore: store,
          isHeartbeatFresh: isHeartbeatFresh || (() => hasFreshWorkerHeartbeat(supabase)),
          logger,
        },
        timeoutMs,
      );
      // One wake is enough for the single worker; report the first attempt.
      return describeStaleWake(result);
    }
    return null;
  } catch (error) {
    logger.warn?.(
      `trends stale video-save wake failed: ${error instanceof Error ? error.message : error}`,
    );
    return null;
  }
}
