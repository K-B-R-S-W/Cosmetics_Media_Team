import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const supabase = getServerSupabase();

    // 1. Fetch calibration factors
    const { data: calibrationRows, error: calErr } = await supabase
      .from("prediction_calibration")
      .select("*")
      .order("sample_count", { ascending: false });

    if (calErr) {
      return internalError(calErr, { route: "prediction/calibration" });
    }

    // 2. Fetch completed prediction runs with actuals to compute live 5-way diagnostic breakdown
    const { data: actualRows, error: actErr } = await supabase
      .from("prediction_actuals")
      .select(`
        id,
        checkpoint,
        actual_views,
        recorded_at,
        link_generation,
        status,
        prediction_runs (
          id,
          video_id,
          platform,
          content_type,
          product_category,
          p50_views,
          calibration_factor,
          timing_score,
          is_new_presenter,
          novelty_penalty_applied,
          link_generation,
          is_test
        )
      `)
      .order("recorded_at", { ascending: false })
      .limit(500);

    if (actErr) {
      return internalError(actErr, { route: "prediction/calibration" });
    }

    // 3. Query content_features to accurately populate 3-state repetition risk
    const { data: featureRows } = await supabase
      .from("content_features")
      .select("post_id, repetition_risk, features")
      .eq("post_type", "analyzed_video");

    const featMap = new Map();
    for (const f of featureRows || []) {
      if (f.post_id) {
        featMap.set(String(f.post_id), f);
      }
    }

    const breakdown = {
      by_presenter_tier: {
        established: { count: 0, sum_ape: 0, mape: 0 },
        new_presenter: { count: 0, sum_ape: 0, mape: 0 },
      },
      by_novelty_risk: {
        LOW: { count: 0, sum_ape: 0, mape: 0 },
        MODERATE: { count: 0, sum_ape: 0, mape: 0 },
        HIGH: { count: 0, sum_ape: 0, mape: 0 },
      },
      by_format: {},
      by_timing_fit: {
        peak: { count: 0, sum_ape: 0, mape: 0 },
        baseline: { count: 0, sum_ape: 0, mape: 0 },
        off_peak: { count: 0, sum_ape: 0, mape: 0 },
      },
      by_platform: {},
    };

    let totalApe = 0;
    let totalSamples = 0;

    if (actualRows && actualRows.length > 0) {
      for (const row of actualRows) {
        const run = row.prediction_runs;
        if (!run || run.is_test) continue;
        if (row.status !== "on_time") continue;
        if (Number(row.link_generation ?? 0) !== Number(run.link_generation ?? 0)) continue;

        const actualViews = Number(row.actual_views || 0);
        const predictedP50 = Number(run.p50_views || 0);
        if (actualViews <= 0 || predictedP50 <= 0) continue;

        const ape = (Math.abs(actualViews - predictedP50) / actualViews) * 100.0;
        totalApe += ape;
        totalSamples += 1;

        // Presenter Tier
        const presKey = run.is_new_presenter ? "new_presenter" : "established";
        breakdown.by_presenter_tier[presKey].count += 1;
        breakdown.by_presenter_tier[presKey].sum_ape += ape;

        // Novelty Risk (3-state: LOW, MODERATE, HIGH)
        const feat = run.video_id ? featMap.get(String(run.video_id)) : null;
        let novKey = feat?.repetition_risk ? String(feat.repetition_risk).toUpperCase() : null;
        if (!novKey || !breakdown.by_novelty_risk[novKey]) {
          novKey = run.novelty_penalty_applied ? "MODERATE" : "LOW";
        }
        breakdown.by_novelty_risk[novKey].count += 1;
        breakdown.by_novelty_risk[novKey].sum_ape += ape;

        // Format
        const fmtKey = run.content_type || feat?.features?.content_type || "product";
        if (!breakdown.by_format[fmtKey]) {
          breakdown.by_format[fmtKey] = { count: 0, sum_ape: 0, mape: 0 };
        }
        breakdown.by_format[fmtKey].count += 1;
        breakdown.by_format[fmtKey].sum_ape += ape;

        // Timing Fit
        const tScore = Number(run.timing_score || 1.0);
        let timingKey = "baseline";
        if (tScore > 1.05) timingKey = "peak";
        else if (tScore < 0.95) timingKey = "off_peak";

        breakdown.by_timing_fit[timingKey].count += 1;
        breakdown.by_timing_fit[timingKey].sum_ape += ape;

        // Platform
        const platKey = run.platform || "instagram";
        if (!breakdown.by_platform[platKey]) {
          breakdown.by_platform[platKey] = { count: 0, sum_ape: 0, mape: 0 };
        }
        breakdown.by_platform[platKey].count += 1;
        breakdown.by_platform[platKey].sum_ape += ape;
      }
    }

    // Compute MAPEs
    const computeMape = (bucket) => {
      for (const key of Object.keys(bucket)) {
        const item = bucket[key];
        item.mape = item.count > 0 ? Math.round((item.sum_ape / item.count) * 10) / 10 : 0.0;
      }
    };

    computeMape(breakdown.by_presenter_tier);
    computeMape(breakdown.by_novelty_risk);
    computeMape(breakdown.by_format);
    computeMape(breakdown.by_timing_fit);
    computeMape(breakdown.by_platform);

    const overallMape = totalSamples > 0 ? Math.round((totalApe / totalSamples) * 10) / 10 : 0.0;

    return NextResponse.json({
      success: true,
      overallMape,
      totalSamples,
      calibrationFactors: calibrationRows || [],
      breakdown,
    });
  } catch (err) {
    return internalError(err, { route: "prediction/calibration" });
  }
}
