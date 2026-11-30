/**
 * Enqueue one Trends scan.
 *
 * Production safety: this NEVER writes a trends row into ``scraper_runs``. The
 * deployed Fly worker does not know the trends run types and would execute such a
 * row as competitor ingest, so the queue lives in ``trend_runs`` and is driven by
 * the redeployed worker (or, in Phase 1, by the backend CLI called directly).
 *
 * A second scan while one is queued or running is refused with a clear message;
 * the fixed scope key is why only one can be active at a time.
 */

import { RUNS_TABLE, activeScanRun } from "./items.js";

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

export const TRENDS_SCAN_SCOPE_KEY = "trends_scan:tiktok:all";

export async function enqueueTrendScan({
  supabase,
  seeds,
  resultsPerSeed,
  resultsCap,
  spendCapUsd,
  estimateUsd,
  requestedBy,
}) {
  const active = await activeScanRun(supabase);
  if (active) {
    throw new TrendScanError(
      "A scan is already running. Wait for it to finish before starting another.",
      409,
    );
  }

  const now = new Date().toISOString();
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
      created_at: now,
    })
    .select("*");
  if (error) throw new TrendScanError("Could not queue the scan. Try again.", 500);
  return (data || [])[0] || null;
}
