import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { activeScanRun, listRuns, listSeeds } from "@/lib/trends/items.js";
import {
  DEFAULT_RESULTS_CAP,
  DEFAULT_RESULTS_PER_SEED,
  DEFAULT_SPEND_CAP_USD,
  DEFAULT_COST_PER_RESULT_USD,
  DEFAULT_WINDOW_DAYS,
  DEFAULT_MIN_VIEWS,
  estimatedScanCost,
} from "@/lib/trends/constants.js";
import { enqueueTrendScan, TrendScanError } from "@/lib/trends/scanQueue.js";
import { trendsWorkerEnabled } from "@/lib/trends/jobs.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [runs, seeds, active] = await Promise.all([
      listRuns(supabase),
      listSeeds(supabase),
      activeScanRun(supabase),
    ]);
    return NextResponse.json({
      runs,
      active,
      seedCount: seeds.filter((seed) => seed.is_active).length,
    });
  } catch (error) {
    return internalError(error, { route: "trends/scans" });
  }
}

export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    if (!trendsWorkerEnabled()) {
      // No worker on this deployment can run a trends scan yet. Refuse before any
      // row is written, so nothing is ever queued that the old worker would claim.
      return NextResponse.json(
        { error: "Trends scanning is not switched on in this deployment yet." },
        { status: 503 },
      );
    }

    const body = await request.json().catch(() => ({}));
    const supabase = getServerSupabase();
    const seeds = (await listSeeds(supabase)).filter((seed) => seed.is_active);
    if (seeds.length === 0) {
      return NextResponse.json(
        { error: "No active Trend sources. Turn at least one on in Settings." },
        { status: 400 },
      );
    }

    const resultsPerSeed = positiveInt(body.resultsPerSeed, DEFAULT_RESULTS_PER_SEED);
    const resultsCap = positiveInt(body.resultsCap, DEFAULT_RESULTS_CAP);
    const spendCap = positiveNumber(body.spendCapUsd, DEFAULT_SPEND_CAP_USD);
    const requested = Math.min(seeds.length * resultsPerSeed, resultsCap);
    const estimate = estimatedScanCost(requested, DEFAULT_COST_PER_RESULT_USD);
    if (estimate > spendCap) {
      return NextResponse.json(
        { error: `The estimate ($${estimate.toFixed(3)}) is above the $${spendCap.toFixed(2)} spend cap.` },
        { status: 400 },
      );
    }

    const run = await enqueueTrendScan({
      supabase,
      seeds: seeds.map((seed) => seed.term),
      resultsPerSeed,
      resultsCap,
      spendCapUsd: spendCap,
      estimateUsd: estimate,
      requestedBy: user.email || user.id,
      // Written onto the scraper_runs row so the worker runs the same window and
      // view floor the dialog quoted, instead of its own fallback defaults.
      windowDays: DEFAULT_WINDOW_DAYS,
      minViews: DEFAULT_MIN_VIEWS,
    });
    return NextResponse.json(
      {
        run: run.run,
        queue: run.queue,
        // started / already_running / disabled / failed, with the real reason.
        wake: run.wake,
        estimate,
        isEstimate: true,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof TrendScanError) {
      // `error.publicMessage` is a fixed sentence chosen at the throw site, never a
      // caught error's text.
      return NextResponse.json({ error: error.publicMessage }, { status: error.status });
    }
    return internalError(error, { route: "trends/scans" });
  }
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}
