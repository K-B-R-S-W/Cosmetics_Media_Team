import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  normalizePlatform,
  fetchComparablePools,
  fetchCalibrationFactor,
  getTopTimingWindows,
  mapTalentToSignature,
  predictPerformance,
  WhatIfSimulator,
} from "@/lib/whatIfEngine";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = normalizePlatform(searchParams.get("platform") || "instagram");
    const contentType = searchParams.get("contentType") || "product";

    const supabase = getServerSupabase();

    // 1. Fetch available presenter talent clusters
    const { data: clusters } = await supabase
      .from("presenter_clusters")
      .select("id, cluster_label, sample_count, avg_views")
      .order("sample_count", { ascending: false })
      .limit(20);

    const talentOptions = [
      {
        id: "NEW_TALENT",
        label: "New / Unvetted Presenter",
        cluster_label: "New Presenter",
        is_new_presenter: true,
        confidence_spread_multiplier: 1.45,
        avg_views: 0,
        sample_count: 0,
      },
      {
        id: "VOICEOVER",
        label: "Voiceover / Product Only",
        cluster_label: "VOICEOVER",
        is_new_presenter: false,
        confidence_spread_multiplier: 1.0,
        avg_views: 0,
        sample_count: 0,
      },
    ];

    if (clusters && clusters.length > 0) {
      for (const c of clusters) {
        talentOptions.push({
          id: c.id,
          label: `${c.cluster_label || "Talent " + c.id.slice(0, 6)} (${Number(c.avg_views || 0).toLocaleString()} avg views)`,
          cluster_label: c.cluster_label,
          is_new_presenter: false,
          confidence_spread_multiplier: 0.8,
          avg_views: c.avg_views,
          sample_count: c.sample_count,
        });
      }
    }

    // 2. Fetch top ranked timing windows
    const timingWindows = await getTopTimingWindows(supabase, platform, contentType, 5);

    return NextResponse.json({
      success: true,
      platform,
      contentType,
      talentOptions,
      timingWindows,
      platforms: [
        { id: "tiktok", label: "TikTok" },
        { id: "instagram", label: "Instagram Reels" },
        { id: "youtube", label: "YouTube Shorts" },
        { id: "facebook", label: "Facebook Reels" },
      ],
      contentTypes: [
        { id: "product", label: "Product Review / Showcase" },
        { id: "tutorial", label: "Step-by-Step Tutorial" },
        { id: "ugc_review", label: "UGC Real Testimonial" },
        { id: "transformation", label: "Before & After Transformation" },
        { id: "routine", label: "Daily Routine / GRWM" },
      ],
      productCategories: [
        { id: "skincare", label: "Skincare" },
        { id: "haircare", label: "Haircare" },
        { id: "makeup", label: "Makeup" },
        { id: "fragrance", label: "Fragrance" },
        { id: "bodycare", label: "Bodycare" },
      ],
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      mode = "pre_production",
      jobId = null,
      videoId = null,
      platform = "instagram",
      contentType = "product",
      productCategory = "skincare",
      presenterSignature = null,
      noveltyRisk = "LOW",
      noveltyScore = 85.0,
      timingScore = 1.0,
      calibrationFactor = null,
      customScenarios = null,
      saveScenario = false,
      scenarioToSave = null,
    } = body;

    const supabase = getServerSupabase();
    const normPlat = normalizePlatform(platform);

    // Fetch cascading pools for the baseline
    const basePools = await fetchComparablePools(supabase, normPlat, contentType, productCategory);

    // Map presenter signature
    const activePresenter = mapTalentToSignature(presenterSignature);

    // Determine calibration factor
    let baseCalFactor = 1.0;
    if (calibrationFactor !== null && calibrationFactor !== undefined) {
      baseCalFactor = Number(calibrationFactor);
    } else {
      baseCalFactor = await fetchCalibrationFactor({
        supabase,
        platform: normPlat,
        contentType,
        productCategory,
      });
    }

    // Calculate baseline prediction
    const baseForecast = predictPerformance({
      platform: normPlat,
      ownPostViews: basePools.own_post_views,
      competitorPostViews: basePools.competitor_post_views,
      noveltyRisk,
      noveltyScore,
      presenterSignature: activePresenter,
      timingScore: Number(timingScore) || 1.0,
      calibrationFactor: baseCalFactor,
      qcPassed: true,
    });

    const simulator = new WhatIfSimulator(baseForecast, basePools);
    let scenarios = [];

    if (customScenarios && Array.isArray(customScenarios) && customScenarios.length > 0) {
      for (const cs of customScenarios) {
        if (cs.type === "presenter") {
          const talentSig = mapTalentToSignature(cs.talent);
          scenarios.push(simulator.simulatePresenterSwap(talentSig));
        } else if (cs.type === "hook") {
          scenarios.push(simulator.simulateHookVariant(cs.noveltyRisk || "LOW", cs.noveltyScore || 90.0));
        } else if (cs.type === "timing") {
          scenarios.push(simulator.simulateTimingShift(Number(cs.timingScore || 1.15), cs.label || "Peak Window"));
        } else if (cs.type === "platform") {
          const targetPools = await fetchComparablePools(supabase, cs.platform, contentType, productCategory);
          const targetCalFactor = await fetchCalibrationFactor({
            supabase,
            platform: cs.platform,
            contentType,
            productCategory,
          });
          scenarios.push(simulator.simulatePlatformShift(cs.platform, targetPools, targetCalFactor));
        } else if (cs.type === "format") {
          const targetPools = await fetchComparablePools(supabase, normPlat, cs.contentType, productCategory);
          const targetCalFactor = await fetchCalibrationFactor({
            supabase,
            platform: normPlat,
            contentType: cs.contentType,
            productCategory,
          });
          scenarios.push(simulator.simulateFormatShift(cs.contentType, targetPools, targetCalFactor));
        }
      }
    } else {
      // Generate default comprehensive matrix
      const altPlatforms = {};
      for (const ap of ["tiktok", "instagram", "youtube"]) {
        if (normalizePlatform(ap) !== normPlat) {
          altPlatforms[ap] = await fetchComparablePools(supabase, ap, contentType, productCategory);
        }
      }

      const altFormats = {};
      for (const af of ["tutorial", "ugc_review", "transformation"]) {
        if (af !== contentType) {
          altFormats[af] = await fetchComparablePools(supabase, normPlat, af, productCategory);
        }
      }

      scenarios = simulator.generateMatrixScenarios({
        talentOptions: [
          mapTalentToSignature({ id: "NEW_TALENT", is_new_presenter: true }),
          mapTalentToSignature({ id: "VOICEOVER", is_new_presenter: false, cluster_label: "VOICEOVER" }),
        ],
        peakTimingScore: 1.15,
        altPlatforms,
        altFormats,
      });
    }

    let savedRunId = null;
    if (saveScenario && scenarioToSave) {
      const runType = mode === "pre_production" ? "what_if_preproduction" : "what_if_scenario";
      const { data: insertRes, error: insertErr } = await supabase
        .from("prediction_runs")
        .insert({
          video_id: videoId || null,
          job_id: jobId || null,
          platform: normPlat,
          run_type: runType,
          scenario_name: scenarioToSave.scenario_name || "Counterfactual Scenario",
          scenario_params: {
            mode,
            variable_changed: scenarioToSave.variable_changed,
            old_val: scenarioToSave.old_val,
            new_val: scenarioToSave.new_val,
            delta_p50_pct: scenarioToSave.delta_p50_pct,
            delta_p50_views: scenarioToSave.delta_p50_views,
          },
          p25_views: scenarioToSave.p25_views,
          p50_views: scenarioToSave.p50_views,
          p75_views: scenarioToSave.p75_views,
          calibration_factor: baseCalFactor,
          content_type: contentType,
          product_category: productCategory,
          timing_score: Number(timingScore) || 1.0,
          confidence_score: scenarioToSave.confidence_score,
          confidence_range_width: Math.abs(scenarioToSave.p75_views - scenarioToSave.p25_views),
          benchmark_own: baseForecast.benchmark_own,
          benchmark_competitor: baseForecast.benchmark_competitor,
          presenter_spread_multiplier: activePresenter.confidenceSpreadMultiplier,
          is_new_presenter: activePresenter.isNewPresenter,
          explanation_text: scenarioToSave.narrative,
          novelty_penalty_applied: Boolean(baseForecast.novelty_penalty_pct > 0),
          presenter_adjustment_applied: Boolean(activePresenter.confidenceSpreadMultiplier !== 1.0 || activePresenter.isNewPresenter),
        })
        .select("id")
        .single();

      if (!insertErr && insertRes) {
        savedRunId = insertRes.id;
      }
    }

    return NextResponse.json({
      success: true,
      mode,
      baseline: {
        platform: baseForecast.platform,
        contentType,
        productCategory,
        p25: baseForecast.p25_views,
        p50: baseForecast.p50_views,
        p75: baseForecast.p75_views,
        confidence: Math.round(baseForecast.confidence_score * 100),
        benchmarkOwn: baseForecast.benchmark_own,
        benchmarkCompetitor: baseForecast.benchmark_competitor,
        noveltyRisk: baseForecast.novelty_risk,
        narrative: baseForecast.narrative_summary,
        ownMatchTier: basePools.own_match_tier,
        competitorMatchTier: basePools.competitor_match_tier,
        ownPoolSize: (basePools.own_post_views || []).length,
        competitorPoolSize: (basePools.competitor_post_views || []).length,
      },
      scenarios,
      savedRunId,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
