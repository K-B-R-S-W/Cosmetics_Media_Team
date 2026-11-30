import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { listSeeds } from "@/lib/trends/items.js";
import {
  DEFAULT_COST_PER_RESULT_USD,
  DEFAULT_RESULTS_CAP,
  DEFAULT_RESULTS_PER_SEED,
  estimatedScanCost,
} from "@/lib/trends/constants.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The confirm dialog's numbers. Always labelled an estimate: the authoritative
 * figure is Apify's usage_total_usd, which the run records in trend_runs.cost_usd.
 */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const seeds = (await listSeeds(supabase)).filter((seed) => seed.is_active);
    const requested = Math.min(seeds.length * DEFAULT_RESULTS_PER_SEED, DEFAULT_RESULTS_CAP);
    return NextResponse.json({
      seedCount: seeds.length,
      resultsPerSeed: DEFAULT_RESULTS_PER_SEED,
      resultsCap: DEFAULT_RESULTS_CAP,
      requestedResults: requested,
      costPerResultUsd: DEFAULT_COST_PER_RESULT_USD,
      estimatedCostUsd: estimatedScanCost(requested, DEFAULT_COST_PER_RESULT_USD),
      isEstimate: true,
      note: "Estimate only. The run records Apify's actual usage.",
    });
  } catch (error) {
    return internalError(error, { route: "trends/scans/estimate" });
  }
}
