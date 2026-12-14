import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { listSeeds } from "@/lib/trends/items.js";
import { seedPlatform } from "@/lib/trends/seeds.js";
import {
  SCANNABLE_PLATFORMS,
  platformResultsCap,
  estimatedScanCost,
  platformCostPerResult,
  platformResultsPerSeed,
} from "@/lib/trends/constants.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The confirm dialog's numbers. Always labelled an estimate: the authoritative
 * figure is Apify's usage_total_usd, which the run records in trend_runs.cost_usd.
 */
export async function GET(request) {
  try {
    const requestedPlatform = new URL(request.url).searchParams.get("platform") || "tiktok";
    const platform = SCANNABLE_PLATFORMS.includes(requestedPlatform) ? requestedPlatform : "tiktok";
    const supabase = getServerSupabase();
    const seeds = (await listSeeds(supabase)).filter(
      (seed) => seed.is_active && seedPlatform(seed) === platform,
    );
    const perSeed = platformResultsPerSeed(platform);
    const requested = Math.min(seeds.length * perSeed, platformResultsCap(platform));
    if (platform === "youtube") {
      return NextResponse.json({
        platform,
        seedCount: seeds.length,
        resultsPerSeed: perSeed,
        resultsCap: platformResultsCap(platform),
        requestedResults: requested,
        costPerResultUsd: 0,
        estimatedCostUsd: 0,
        isEstimate: true,
        note: "Free: a YouTube scan uses API quota, not money.",
      });
    }
    return NextResponse.json({
      platform,
      seedCount: seeds.length,
      resultsPerSeed: perSeed,
      resultsCap: platformResultsCap(platform),
      requestedResults: requested,
      costPerResultUsd: platformCostPerResult(platform),
      estimatedCostUsd: estimatedScanCost(requested, platformCostPerResult(platform)),
      isEstimate: true,
      note: "Estimate only. The run records Apify's actual usage.",
    });
  } catch (error) {
    return internalError(error, { route: "trends/scans/estimate" });
  }
}
