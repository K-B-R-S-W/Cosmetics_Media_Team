import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { computeCalibrationSummary } from "@/lib/calibrationSummary";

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

    const { overallMape, totalSamples, breakdown } = computeCalibrationSummary(actualRows, featureRows);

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
