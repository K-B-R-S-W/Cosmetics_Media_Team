/**
 * Enqueue one Trends scan for the shared worker.
 *
 * A scan is TWO rows, in this order:
 *
 *   1. `trend_runs` — the scan identity the page and the history read;
 *   2. `scraper_runs` with run_type `trends_scan` — the queue row the shared
 *      worker claims. Its `details.trend_run_id` is how the worker adopts THIS
 *      run instead of refusing it and creating a second one.
 *
 * Then the worker is woken through the same hook Analyzer / Competitor Intel /
 * Product Intel use. A failed wake never fails the enqueue: both rows stay
 * queued and the response carries the real reason.
 *
 * If the queue row cannot be inserted the `trend_runs` row is cancelled, so a
 * failed enqueue leaves no orphan that would block the next scan.
 */

import { RUNS_TABLE, activeScanRun } from "./items.js";
import {
  TRENDS_SCAN_RUN_TYPE,
  TRENDS_SCAN_SCOPE_KEY,
  insertTrendJob,
  wakeTrendWorker,
} from "./queue.js";

export class TrendScanError extends Error {
  constructor(publicMessage, status = 400) {
    super(publicMessage);
    this.name = "TrendScanError";
    this.status = status;
    // A fixed sentence chosen at the throw site. It is what the route returns, so a
    // caught upstream exception can never reach the client through this path.
    this.publicMessage = publicMessage;
  }
}

export { TRENDS_SCAN_SCOPE_KEY };

async function cancelTrendRun(supabase, runId, message, now) {
  try {
    await supabase
      .from(RUNS_TABLE)
      .update({
        status: "cancelled",
        finished_at: now.toISOString(),
        error_msg: message,
      })
      .eq("id", runId);
  } catch {
    // The original enqueue error is the one worth reporting; a cleanup failure
    // only leaves the row for the 15-minute reaper.
  }
}

export async function enqueueTrendScan({
  supabase,
  platform = "tiktok",
  seeds,
  resultsPerSeed,
  resultsCap,
  spendCapUsd,
  estimateUsd,
  requestedBy,
  windowDays,
  minViews,
  now = new Date(),
  wake = wakeTrendWorker,
}) {
  const active = await activeScanRun(supabase);
  if (active) {
    throw new TrendScanError(
      "A scan is already running. Wait for it to finish before starting another.",
      409,
    );
  }

  const createdAt = now.toISOString();
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .insert({
      status: "queued",
      seeds,
      seed_count: seeds.length,
      results_per_seed: resultsPerSeed,
      results_cap: resultsCap,
      spend_cap_usd: spendCapUsd,
      estimated_cost_usd: estimateUsd,
      requested_by: requestedBy,
      created_at: createdAt,
    })
    .select("*");
  if (error) throw new TrendScanError("Could not queue the scan. Try again.", 500);
  const run = (data || [])[0] || null;
  if (!run?.id) throw new TrendScanError("Could not queue the scan. Try again.", 500);

  // The worker's queue row. `insertTrendJob` never throws, so the failure branch
  // below is the only place an orphan trend_runs row could come from.
  const job = await insertTrendJob(supabase, {
    runType: TRENDS_SCAN_RUN_TYPE,
    scopeKey: TRENDS_SCAN_SCOPE_KEY,
    now,
    details: {
      trend_run_id: run.id,
      platform,
      results_per_seed: resultsPerSeed,
      results_cap: resultsCap,
      spend_cap_usd: spendCapUsd,
      window_days: windowDays,
      min_views: minViews,
      requested_by: requestedBy,
    },
  });

  if (job.error) {
    if (job.duplicate) {
      // The partial unique index refused a second active scan: another row won
      // the race. Cancel ours so the two checks (activeScanRun + the index)
      // always leave exactly one queued scan.
      await cancelTrendRun(supabase, run.id, "Another scan is already queued.", now);
      throw new TrendScanError(
        "A scan is already running. Wait for it to finish before starting another.",
        409,
      );
    }
    await cancelTrendRun(supabase, run.id, "The worker queue rejected the scan.", now);
    throw new TrendScanError("Could not queue the scan. Try again.", 500);
  }

  const wakeResult = await wake({ source: "trends-scan", runId: job.id });
  return {
    run: { ...run, status: "queued" },
    queue: {
      id: job.id,
      run_type: TRENDS_SCAN_RUN_TYPE,
      scope_key: TRENDS_SCAN_SCOPE_KEY,
    },
    wake: wakeResult,
  };
}
