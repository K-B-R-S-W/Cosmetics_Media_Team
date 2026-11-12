/**
 * whatIfEngine.js — Server-Side Deterministic What-If Counterfactual Engine
 * Master Spec v1 (§10, §15, §16, §19)
 * 100% mathematical parity with backend/prediction/scorer.py and what_if.py.
 */

const DEFAULT_OWN_VIEWS = [15000, 25000, 35000, 48000];
const DEFAULT_COMPETITOR_VIEWS = [20000, 32000, 50000];

const DEFAULT_PEAK_WINDOWS = [
  { weekday: "Wednesday", hour: 18, bucket: "Wednesday 18:00-19:00", avg_engagement_rate: 0.045, sample_size: 0, is_industry_baseline: true },
  { weekday: "Friday", hour: 19, bucket: "Friday 19:00-20:00", avg_engagement_rate: 0.042, sample_size: 0, is_industry_baseline: true },
  { weekday: "Sunday", hour: 11, bucket: "Sunday 11:00-12:00", avg_engagement_rate: 0.039, sample_size: 0, is_industry_baseline: true },
  { weekday: "Thursday", hour: 12, bucket: "Thursday 12:00-13:00", avg_engagement_rate: 0.036, sample_size: 0, is_industry_baseline: true },
  { weekday: "Monday", hour: 19, bucket: "Monday 19:00-20:00", avg_engagement_rate: 0.034, sample_size: 0, is_industry_baseline: true },
];

export function normalizePlatform(platform) {
  if (!platform) return "instagram";
  const p = String(platform).trim().toLowerCase();
  if (p.includes("tiktok") || p === "tt") return "tiktok";
  if (p.includes("youtube") || p.includes("shorts") || p === "yt") return "youtube";
  if (p.includes("facebook") || p.includes("fb")) return "facebook";
  return "instagram";
}

export const SMALL_SAMPLE_OWN_MIN = 10;
export const SMALL_SAMPLE_COMPETITOR_MIN = 3;
export const SMALL_SAMPLE_LABEL = "Estimate based on a small sample";

/**
 * Honesty badge only. It never changes a forecast. It follows the same pool
 * choice as predictPerformance: own history is used at 10+ posts, otherwise the
 * competitor pool, otherwise the built-in fallback pool.
 */
export function selectedPredictionPool({ ownPoolSize = 0, competitorPoolSize = 0 } = {}) {
  const own = Number(ownPoolSize) || 0;
  const competitor = Number(competitorPoolSize) || 0;
  if (own >= SMALL_SAMPLE_OWN_MIN) return { kind: "own", size: own };
  if (competitor > 0) return { kind: "competitor", size: competitor };
  return { kind: "fallback", size: 0 };
}

export function isSmallSample({
  ownMatchTier = null,
  competitorMatchTier = null,
  ownPoolSize = 0,
  competitorPoolSize = 0,
} = {}) {
  if (String(ownMatchTier || "").toLowerCase() === "fallback_pool") return true;
  if (String(competitorMatchTier || "").toLowerCase() === "fallback_pool") return true;
  const own = Number(ownPoolSize) || 0;
  const competitor = Number(competitorPoolSize) || 0;
  if (own === 0 && competitor === 0) return true;
  if (own > 0 && own < SMALL_SAMPLE_OWN_MIN) return true;
  if (competitor > 0 && competitor < SMALL_SAMPLE_COMPETITOR_MIN) return true;
  return false;
}

export function percentile(data, p) {
  if (!data || data.length === 0) return 0;
  const sData = [...data].sort((a, b) => a - b);
  const idx = ((sData.length - 1) * p) / 100.0;
  const lo = Math.floor(idx);
  const hi = Math.min(lo + 1, sData.length - 1);
  return Math.floor(sData[lo] + (sData[hi] - sData[lo]) * (idx - lo));
}

export function mapTalentToSignature(clusterRow) {
  if (!clusterRow || clusterRow.id === "NEW_TALENT" || clusterRow.is_new_presenter) {
    return {
      clusterId: null,
      isNewPresenter: true,
      confidenceSpreadMultiplier: 1.45,
      narrativeNote: "New presenter without historical baseline expands prediction uncertainty.",
      label: "New / Unvetted Presenter",
    };
  }
  if (clusterRow.id === "VOICEOVER" || clusterRow.cluster_label === "VOICEOVER") {
    return {
      clusterId: "VOICEOVER",
      isNewPresenter: false,
      confidenceSpreadMultiplier: 1.0,
      narrativeNote: "Voiceover/product-only format without on-screen presenter.",
      label: "Voiceover / Product Only",
    };
  }
  const label = clusterRow.cluster_label || clusterRow.label || `Talent ${clusterRow.id?.slice(0, 8)}`;
  return {
    clusterId: clusterRow.id,
    isNewPresenter: false,
    confidenceSpreadMultiplier: 0.8,
    narrativeNote: `Established talent ${label} with proven audience retention.`,
    label,
  };
}

export function resolveLegacyPresenterFallback(predictionRunRow, contentFeaturesRow) {
  if (predictionRunRow && predictionRunRow.presenter_spread_multiplier !== null && predictionRunRow.presenter_spread_multiplier !== undefined) {
    return {
      isNewPresenter: Boolean(predictionRunRow.is_new_presenter),
      spreadMultiplier: Number(predictionRunRow.presenter_spread_multiplier),
      isLegacyFallback: false,
    };
  }

  const presenterApplied = Boolean(predictionRunRow?.presenter_adjustment_applied);
  const clusterId = contentFeaturesRow?.presenter_cluster_id;

  if (!presenterApplied) {
    return {
      isNewPresenter: false,
      spreadMultiplier: 1.0,
      isLegacyFallback: true,
      note: "Legacy analysis: Voiceover/no presenter detected.",
    };
  }

  if (clusterId) {
    return {
      isNewPresenter: false,
      spreadMultiplier: 0.8,
      isLegacyFallback: true,
      note: "Legacy analysis: Matched talent cluster.",
    };
  }

  return {
    isNewPresenter: true,
    spreadMultiplier: 1.45,
    isLegacyFallback: true,
    note: "Legacy analysis: New/unmatched talent.",
  };
}

export function predictPerformance({
  platform = "instagram",
  ownPostViews = [],
  competitorPostViews = [],
  noveltyRisk = "LOW",
  noveltyScore = 85.0,
  presenterSignature = { clusterId: "talent_001", isNewPresenter: false, confidenceSpreadMultiplier: 0.8 },
  timingScore = 1.0,
  calibrationFactor = 1.0,
  qcPassed = true,
}) {
  if (!qcPassed) {
    throw new Error("Prediction cannot be calculated while QC has unresolved Must-Fix issues.");
  }

  const pool = ownPostViews.length >= 10 ? ownPostViews : (competitorPostViews.length > 0 ? competitorPostViews : [10000, 20000, 35000]);
  const rawP25 = percentile(pool, 25);
  const rawP50 = percentile(pool, 50);
  const rawP75 = percentile(pool, 75);

  const ownBench = ownPostViews.length > 0 ? percentile(ownPostViews, 50) : rawP50;
  const compBench = competitorPostViews.length > 0 ? percentile(competitorPostViews, 50) : rawP50;

  let noveltyPenalty = 0.0;
  const posSignals = [];
  const negSignals = [];

  if (noveltyRisk === "HIGH") {
    noveltyPenalty = 0.22;
    negSignals.push(`High repetition risk (novelty score ${Math.round(noveltyScore)}/100) - similar to recent post.`);
  } else if (noveltyRisk === "MODERATE") {
    noveltyPenalty = 0.1;
    negSignals.push("Moderate repetition risk - product/format overlap with recent posts.");
  } else {
    posSignals.push(`Fresh creative angle (novelty score ${Math.round(noveltyScore)}/100).`);
  }

  const spreadMult = presenterSignature?.confidenceSpreadMultiplier ?? (presenterSignature?.isNewPresenter ? 1.45 : 0.8);
  if (presenterSignature?.isNewPresenter) {
    negSignals.push("New presenter without historical baseline expands prediction uncertainty.");
  } else {
    posSignals.push(`Established presenter (${presenterSignature?.clusterId || "talent"}) with proven audience retention.`);
  }

  const baseMultiplier = (1.0 - noveltyPenalty) * timingScore * calibrationFactor;
  const adjP50 = Math.floor(rawP50 * baseMultiplier);

  const halfRange = ((rawP75 - rawP25) / 2.0) * spreadMult;
  const adjP25 = Math.max(500, Math.floor(adjP50 - halfRange));
  const adjP75 = Math.max(adjP25 + 1000, Math.floor(adjP50 + halfRange));

  let confidence = 0.85;
  if (presenterSignature?.isNewPresenter) confidence -= 0.15;
  if (noveltyRisk === "HIGH") confidence -= 0.1;
  confidence = Math.round(Math.max(0.3, Math.min(0.98, confidence)) * 100) / 100;

  const narrative = `Expected ${platform} views range between ${adjP25.toLocaleString()} and ${adjP75.toLocaleString()} (median ~${adjP50.toLocaleString()}). ${
    presenterSignature?.narrativeNote || ""
  } ${noveltyPenalty > 0 ? "Freshness penalty applied due to recent overlap." : "Creative angle is well differentiated."}`;

  return {
    platform,
    p25_views: adjP25,
    p50_views: adjP50,
    p75_views: adjP75,
    confidence_score: confidence,
    confidence_range_width: Math.round((adjP75 - adjP25) * 10) / 10,
    benchmark_own: ownBench,
    benchmark_competitor: compBench,
    novelty_penalty_pct: Math.round(noveltyPenalty * 1000) / 10,
    novelty_risk: noveltyRisk,
    calibration_factor: calibrationFactor,
    presenter_cluster_id: presenterSignature?.clusterId || null,
    presenter_uncertainty_factor: spreadMult,
    key_positive_signals: posSignals,
    key_negative_signals: negSignals,
    narrative_summary: narrative,
  };
}

export class WhatIfSimulator {
  constructor(baseForecast, basePools) {
    if (!basePools) {
      throw new Error("basePools is required for WhatIfSimulator.");
    }
    this.baseForecast = baseForecast;
    this.basePools = basePools;
  }

  simulatePresenterSwap(newPresenterSignature, noveltyResult = null) {
    const activeNoveltyRisk = noveltyResult?.repetitionRisk || this.baseForecast.novelty_risk || "LOW";
    const activeNoveltyScore = noveltyResult?.noveltyScore || (activeNoveltyRisk === "LOW" ? 85 : 50);

    const simForecast = predictPerformance({
      platform: this.baseForecast.platform,
      ownPostViews: this.basePools.own_post_views,
      competitorPostViews: this.basePools.competitor_post_views,
      noveltyRisk: activeNoveltyRisk,
      noveltyScore: activeNoveltyScore,
      presenterSignature: newPresenterSignature,
      timingScore: 1.0,
      calibrationFactor: this.baseForecast.calibration_factor ?? 1.0,
      qcPassed: true,
    });

    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    const deltaViews = simForecast.p50_views - this.baseForecast.p50_views;
    const talentName = newPresenterSignature.clusterId || (newPresenterSignature.isNewPresenter ? "New Presenter" : "Voiceover");

    return {
      scenario_name: `Swap Presenter to ${talentName}`,
      scenario_type: "presenter",
      variable_changed: "presenter",
      old_val: this.baseForecast.presenter_cluster_id || "Current Talent",
      new_val: talentName,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: deltaViews,
      confidence_score: simForecast.confidence_score,
      narrative: `Swapping presenter shifts expected range to ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views (${deltaPct >= 0 ? "+" : ""}${deltaPct}% median views vs baseline).`,
    };
  }

  simulateHookVariant(targetNoveltyRisk = "LOW", targetNoveltyScore = 90.0, presenterSignature = null) {
    const activePresenter = presenterSignature || {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };

    const simForecast = predictPerformance({
      platform: this.baseForecast.platform,
      ownPostViews: this.basePools.own_post_views,
      competitorPostViews: this.basePools.competitor_post_views,
      noveltyRisk: targetNoveltyRisk,
      noveltyScore: targetNoveltyScore,
      presenterSignature: activePresenter,
      timingScore: 1.0,
      calibrationFactor: this.baseForecast.calibration_factor ?? 1.0,
      qcPassed: true,
    });

    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    const deltaViews = simForecast.p50_views - this.baseForecast.p50_views;

    return {
      scenario_name: "Optimized Hook & Novelty Variant",
      scenario_type: "hook",
      variable_changed: "hook",
      old_val: this.baseForecast.novelty_risk,
      new_val: targetNoveltyRisk,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: deltaViews,
      confidence_score: simForecast.confidence_score,
      narrative: `Fresh creative hook eliminates repetition risk, delivering ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views (${deltaPct >= 0 ? "+" : ""}${deltaPct}% median shift).`,
    };
  }

  simulateTimingShift(newTimingScore, newTargetDatetimeStr = "Peak Window") {
    const activePresenter = {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };

    const simForecast = predictPerformance({
      platform: this.baseForecast.platform,
      ownPostViews: this.basePools.own_post_views,
      competitorPostViews: this.basePools.competitor_post_views,
      noveltyRisk: this.baseForecast.novelty_risk || "LOW",
      noveltyScore: 85.0,
      presenterSignature: activePresenter,
      timingScore: newTimingScore,
      calibrationFactor: this.baseForecast.calibration_factor ?? 1.0,
      qcPassed: true,
    });

    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    const deltaViews = simForecast.p50_views - this.baseForecast.p50_views;

    return {
      scenario_name: `Shift Timing to ${newTargetDatetimeStr}`,
      scenario_type: "timing",
      variable_changed: "timing",
      old_val: "Baseline Time",
      new_val: newTargetDatetimeStr,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: deltaViews,
      confidence_score: simForecast.confidence_score,
      narrative: `Publishing during ${newTargetDatetimeStr} adjusts distribution to ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views (${deltaPct >= 0 ? "+" : ""}${deltaPct}% median views).`,
    };
  }

  simulatePlatformShift(newPlatform, targetPools, targetCalibrationFactor = null) {
    if (!targetPools || !targetPools.own_post_views) {
      throw new Error("targetPools with own_post_views and competitor_post_views is required for platform shift.");
    }
    const normPlat = normalizePlatform(newPlatform);
    const activePresenter = {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };
    const calFactor = targetCalibrationFactor !== null ? targetCalibrationFactor : (this.baseForecast.calibration_factor ?? 1.0);

    const simForecast = predictPerformance({
      platform: normPlat,
      ownPostViews: targetPools.own_post_views,
      competitorPostViews: targetPools.competitor_post_views,
      noveltyRisk: this.baseForecast.novelty_risk || "LOW",
      noveltyScore: 85.0,
      presenterSignature: activePresenter,
      timingScore: 1.0,
      calibrationFactor: calFactor,
      qcPassed: true,
    });

    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    const deltaViews = simForecast.p50_views - this.baseForecast.p50_views;

    return {
      scenario_name: `Deploy on ${newPlatform.charAt(0).toUpperCase() + newPlatform.slice(1)}`,
      scenario_type: "platform",
      variable_changed: "platform",
      old_val: this.baseForecast.platform,
      new_val: normPlat,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: deltaViews,
      confidence_score: simForecast.confidence_score,
      narrative: `Distributing across ${newPlatform} benchmarks expected reach at ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views (${deltaPct >= 0 ? "+" : ""}${deltaPct}% vs current platform baseline).`,
    };
  }

  simulateFormatShift(newContentType, targetPools, targetCalibrationFactor = null) {
    if (!targetPools || !targetPools.own_post_views) {
      throw new Error("targetPools is required for format shift simulation.");
    }
    const cType = String(newContentType).trim().toLowerCase();
    const activePresenter = {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };
    const calFactor = targetCalibrationFactor !== null ? targetCalibrationFactor : (this.baseForecast.calibration_factor ?? 1.0);

    const simForecast = predictPerformance({
      platform: this.baseForecast.platform,
      ownPostViews: targetPools.own_post_views,
      competitorPostViews: targetPools.competitor_post_views,
      noveltyRisk: this.baseForecast.novelty_risk || "LOW",
      noveltyScore: 85.0,
      presenterSignature: activePresenter,
      timingScore: 1.0,
      calibrationFactor: calFactor,
      qcPassed: true,
    });

    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    const deltaViews = simForecast.p50_views - this.baseForecast.p50_views;

    return {
      scenario_name: `Shift Format to ${cType.charAt(0).toUpperCase() + cType.slice(1)}`,
      scenario_type: "format",
      variable_changed: "content_type",
      old_val: "Current Format",
      new_val: cType,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: deltaViews,
      confidence_score: simForecast.confidence_score,
      narrative: `Shifting creative format to ${cType} projects reach of ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views (${deltaPct >= 0 ? "+" : ""}${deltaPct}% median views).`,
    };
  }

  simulateMultiLever({
    targetNoveltyRisk = "LOW",
    targetNoveltyScore = 90.0,
    newTimingScore = 1.0,
    newPresenterSignature = null,
    targetCalibrationFactor = null,
  } = {}) {
    const activePresenter = newPresenterSignature || {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };
    const calFactor = targetCalibrationFactor !== null ? targetCalibrationFactor : (this.baseForecast.calibration_factor ?? 1.0);

    const simForecast = predictPerformance({
      platform: this.baseForecast.platform,
      ownPostViews: this.basePools.own_post_views,
      competitorPostViews: this.basePools.competitor_post_views,
      noveltyRisk: targetNoveltyRisk,
      noveltyScore: targetNoveltyScore,
      presenterSignature: activePresenter,
      timingScore: newTimingScore,
      calibrationFactor: calFactor,
      qcPassed: true,
    });

    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    const deltaViews = simForecast.p50_views - this.baseForecast.p50_views;

    return {
      scenario_name: "Combined Multi-Lever Optimization",
      scenario_type: "multi",
      variable_changed: "multiple",
      old_val: "Baseline",
      new_val: "Optimized Levers",
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: deltaViews,
      confidence_score: simForecast.confidence_score,
      narrative: `Optimizing multiple levers projects reach of ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views (${deltaPct >= 0 ? "+" : ""}${deltaPct}% median shift).`,
    };
  }

  generateMatrixScenarios({ talentOptions = [], peakTimingScore = 1.15, altPlatforms = {}, altFormats = {} } = {}) {
    const scenarios = [];

    if (talentOptions && talentOptions.length > 0) {
      for (const talent of talentOptions.slice(0, 2)) {
        if (talent.clusterId !== this.baseForecast.presenter_cluster_id) {
          scenarios.push(this.simulatePresenterSwap(talent));
        }
      }
    }

    if (this.baseForecast.novelty_risk !== "LOW") {
      scenarios.push(this.simulateHookVariant("LOW", 90.0));
    }

    if (peakTimingScore !== 1.0) {
      scenarios.push(this.simulateTimingShift(peakTimingScore, "Peak Wednesday 18:00"));
    }

    for (const [platName, pools] of Object.entries(altPlatforms)) {
      if (normalizePlatform(platName) !== normalizePlatform(this.baseForecast.platform)) {
        scenarios.push(this.simulatePlatformShift(platName, pools));
      }
    }

    for (const [fmtName, pools] of Object.entries(altFormats)) {
      scenarios.push(this.simulateFormatShift(fmtName, pools));
    }

    return scenarios;
  }
}

export async function fetchCalibrationFactor({ supabase, platform, contentType = "product", productCategory = "skincare" } = {}) {
  if (!supabase) return 1.0;
  const normPlat = normalizePlatform(platform);
  const cType = String(contentType || "product").trim().toLowerCase();
  const pCat = String(productCategory || "skincare").trim().toLowerCase();

  const extractFactor = (row) => {
    if (!row) return null;
    if (row.calibration_factor !== null && row.calibration_factor !== undefined) {
      const val = Number(row.calibration_factor);
      if (!isNaN(val) && val > 0) return val;
    }
    if (row.calibration_weights && typeof row.calibration_weights === "object") {
      const wFactor = Number(row.calibration_weights.factor);
      if (!isNaN(wFactor) && wFactor > 0) return wFactor;
    }
    return null;
  };

  try {
    const { data: t1 } = await supabase
      .from("prediction_calibration")
      .select("calibration_factor, calibration_weights, sample_count")
      .eq("platform", normPlat)
      .eq("content_type", cType)
      .eq("product_category", pCat)
      .gte("sample_count", 5)
      .maybeSingle();

    const f1 = extractFactor(t1);
    if (f1 !== null) return f1;

    const { data: t2 } = await supabase
      .from("prediction_calibration")
      .select("calibration_factor, calibration_weights, sample_count")
      .eq("platform", normPlat)
      .eq("content_type", cType)
      .eq("product_category", "__ALL__")
      .gte("sample_count", 5)
      .maybeSingle();

    const f2 = extractFactor(t2);
    if (f2 !== null) return f2;

    const { data: t3 } = await supabase
      .from("prediction_calibration")
      .select("calibration_factor, calibration_weights, sample_count")
      .eq("platform", normPlat)
      .eq("content_type", "__ALL__")
      .eq("product_category", "__ALL__")
      .gte("sample_count", 5)
      .maybeSingle();

    const f3 = extractFactor(t3);
    if (f3 !== null) return f3;
  } catch {
    return 1.0;
  }

  return 1.0;
}

export async function fetchComparablePools(supabase, platform, contentType = "product", productCategory = "skincare") {
  const normPlat = normalizePlatform(platform);
  const cType = String(contentType || "product").trim().toLowerCase();
  const pCat = String(productCategory || "skincare").trim().toLowerCase();

  let ownPostViews = [...DEFAULT_OWN_VIEWS];
  let competitorPostViews = [...DEFAULT_COMPETITOR_VIEWS];
  let matchedOwnPosts = [];
  let matchedCompPosts = [];
  let ownMatchTier = "fallback_pool";
  let competitorMatchTier = "fallback_pool";

  try {
    // Tier 1: product_category + content_type
    const { data: t1Own } = await supabase
      .from("own_posts")
      .select("id, views, posted_at, content_type, product_category")
      .eq("platform", normPlat)
      .eq("content_type", cType)
      .eq("product_category", pCat)
      .gt("views", 0)
      .order("posted_at", { ascending: false })
      .limit(100);

    if (t1Own && t1Own.length >= 5) {
      ownPostViews = t1Own.map((r) => Number(r.views)).filter(Boolean);
      matchedOwnPosts = t1Own;
      ownMatchTier = "product_category+content_type";
    } else {
      // Tier 2: content_type
      const { data: t2Own } = await supabase
        .from("own_posts")
        .select("id, views, posted_at, content_type, product_category")
        .eq("platform", normPlat)
        .eq("content_type", cType)
        .gt("views", 0)
        .order("posted_at", { ascending: false })
        .limit(100);

      if (t2Own && t2Own.length >= 5) {
        ownPostViews = t2Own.map((r) => Number(r.views)).filter(Boolean);
        matchedOwnPosts = t2Own;
        ownMatchTier = "content_type";
      } else {
        // Tier 3: platform_only
        const { data: t3Own } = await supabase
          .from("own_posts")
          .select("id, views, posted_at, content_type, product_category")
          .eq("platform", normPlat)
          .gt("views", 0)
          .order("posted_at", { ascending: false })
          .limit(100);

        if (t3Own && t3Own.length >= 5) {
          ownPostViews = t3Own.map((r) => Number(r.views)).filter(Boolean);
          matchedOwnPosts = t3Own;
          ownMatchTier = "platform_only";
        }
      }
    }

    // Competitor Tier 1
    const { data: t1Comp } = await supabase
      .from("competitor_posts")
      .select("id, views, posted_at, content_type, product_category")
      .eq("platform", normPlat)
      .eq("content_type", cType)
      .eq("product_category", pCat)
      .gt("views", 0)
      .order("posted_at", { ascending: false })
      .limit(100);

    if (t1Comp && t1Comp.length >= 3) {
      competitorPostViews = t1Comp.map((r) => Number(r.views)).filter(Boolean);
      matchedCompPosts = t1Comp;
      competitorMatchTier = "product_category+content_type";
    } else {
      // Competitor Tier 2
      const { data: t2Comp } = await supabase
        .from("competitor_posts")
        .select("id, views, posted_at, content_type, product_category")
        .eq("platform", normPlat)
        .eq("content_type", cType)
        .gt("views", 0)
        .order("posted_at", { ascending: false })
        .limit(100);

      if (t2Comp && t2Comp.length >= 3) {
        competitorPostViews = t2Comp.map((r) => Number(r.views)).filter(Boolean);
        matchedCompPosts = t2Comp;
        competitorMatchTier = "content_type";
      } else {
        // Competitor Tier 3
        const { data: t3Comp } = await supabase
          .from("competitor_posts")
          .select("id, views, posted_at, content_type, product_category")
          .eq("platform", normPlat)
          .gt("views", 0)
          .order("posted_at", { ascending: false })
          .limit(100);

        if (t3Comp && t3Comp.length >= 3) {
          competitorPostViews = t3Comp.map((r) => Number(r.views)).filter(Boolean);
          matchedCompPosts = t3Comp;
          competitorMatchTier = "platform_only";
        }
      }
    }
  } catch (err) {
    console.error("fetchComparablePools error:", err);
  }

  return {
    own_post_views: ownPostViews,
    competitor_post_views: competitorPostViews,
    matched_own_posts: matchedOwnPosts,
    matched_comp_posts: matchedCompPosts,
    own_match_tier: ownMatchTier,
    competitor_match_tier: competitorMatchTier,
  };
}

export async function getTopTimingWindows(supabase, platform = "instagram", contentType = "product", topN = 5) {
  const normPlat = normalizePlatform(platform);
  const cType = String(contentType || "product").trim().toLowerCase();

  try {
    const { data: ownPosts } = await supabase
      .from("own_posts")
      .select("likes, comments, shares, views, posted_at")
      .eq("platform", normPlat)
      .eq("content_type", cType);

    const { data: compPosts } = await supabase
      .from("competitor_posts")
      .select("likes, comments, shares, views, posted_at")
      .eq("platform", normPlat)
      .eq("content_type", cType);

    const allRows = [...(ownPosts || []), ...(compPosts || [])];
    const bucketMap = {};

    for (const r of allRows) {
      if (!r.posted_at || !r.views || Number(r.views) <= 0) continue;
      const dt = new Date(r.posted_at);
      if (isNaN(dt.getTime())) continue;

      const weekday = dt.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
      const hour = dt.getUTCHours();
      const key = `${weekday}_${hour}`;

      const interactions = Number(r.likes || 0) + Number(r.comments || 0) + Number(r.shares || 0);
      const rate = interactions / Number(r.views);

      if (!bucketMap[key]) bucketMap[key] = { weekday, hour, rates: [] };
      bucketMap[key].rates.push(rate);
    }

    const scored = [];
    for (const item of Object.values(bucketMap)) {
      if (item.rates.length >= 2) {
        const sum = item.rates.reduce((a, b) => a + b, 0);
        const avg = sum / item.rates.length;
        const bucketName = `${item.weekday} ${String(item.hour).padStart(2, "0")}:00-${String((item.hour + 1) % 24).padStart(2, "0")}:00`;
        scored.push({
          weekday: item.weekday,
          hour: item.hour,
          bucket: bucketName,
          avg_engagement_rate: Math.round(avg * 10000) / 10000,
          sample_size: item.rates.length,
          is_industry_baseline: false,
        });
      }
    }

    scored.sort((a, b) => b.avg_engagement_rate - a.avg_engagement_rate);
    if (scored.length >= topN) return scored.slice(0, topN);

    const seen = new Set(scored.map((s) => `${s.weekday}_${s.hour}`));
    for (const def of DEFAULT_PEAK_WINDOWS) {
      const k = `${def.weekday}_${def.hour}`;
      if (!seen.has(k)) {
        scored.push(def);
        seen.add(k);
        if (scored.length >= topN) break;
      }
    }
    return scored.slice(0, topN);
  } catch (err) {
    return DEFAULT_PEAK_WINDOWS.slice(0, topN);
  }
}

export function computeWhatIfScenario({ report, lever, leverParams = {}, prefetchedPools = null }) {
  const basePools = prefetchedPools || {
    own_post_views: report.own_post_views || DEFAULT_OWN_VIEWS,
    competitor_post_views: report.competitor_post_views || DEFAULT_COMPETITOR_VIEWS,
    own_match_tier: "direct_report",
    competitor_match_tier: "direct_report",
  };

  const baseForecast = {
    platform: report.platform || "instagram",
    p25_views: report.prediction_p25_views,
    p50_views: report.prediction_p50_views,
    p75_views: report.prediction_p75_views,
    confidence_score: report.prediction_confidence_score || 0.85,
    benchmark_own: report.benchmark_own_p50,
    benchmark_competitor: report.benchmark_competitor_p50,
    novelty_risk: report.repetition_risk || "LOW",
    calibration_factor: report.calibration_factor !== undefined && report.calibration_factor !== null ? Number(report.calibration_factor) : 1.0,
    presenter_cluster_id: report.presenter_cluster_id || null,
    presenter_uncertainty_factor: report.presenter_spread_multiplier || (report.is_new_presenter ? 1.45 : 0.8),
  };

  const simulator = new WhatIfSimulator(baseForecast, basePools);

  if (lever === "presenter") {
    const sig = mapTalentToSignature(leverParams.talent);
    return simulator.simulatePresenterSwap(sig);
  }
  if (lever === "hook") {
    return simulator.simulateHookVariant(leverParams.target_novelty_risk || "LOW", leverParams.target_novelty_score || 90.0);
  }
  if (lever === "timing") {
    return simulator.simulateTimingShift(Number(leverParams.new_timing_score || 1.15), leverParams.new_target_datetime_str || "Peak Window");
  }
  if (lever === "platform") {
    return simulator.simulatePlatformShift(leverParams.target_platform, prefetchedPools, leverParams.target_calibration_factor ?? null);
  }
  if (lever === "format") {
    return simulator.simulateFormatShift(leverParams.target_content_type, prefetchedPools, leverParams.target_calibration_factor ?? null);
  }

  throw new Error(`Unknown lever: ${lever}`);
}

export function computePreproductionSimulation({ baselineParams = {}, lever = "presenter", leverParams = {}, prefetchedPools = null }) {
  const pools = prefetchedPools || {
    own_post_views: [...DEFAULT_OWN_VIEWS],
    competitor_post_views: [...DEFAULT_COMPETITOR_VIEWS],
    own_match_tier: "fallback_pool",
    competitor_match_tier: "fallback_pool",
  };

  const talentSig = mapTalentToSignature({ id: baselineParams.talent_mode === "voiceover" ? "VOICEOVER" : (baselineParams.talent_mode === "new_talent" ? "NEW_TALENT" : "talent_001") });
  const baseForecast = predictPerformance({
    platform: baselineParams.platform || "instagram",
    ownPostViews: pools.own_post_views,
    competitorPostViews: pools.competitor_post_views,
    noveltyRisk: baselineParams.novelty_risk || "LOW",
    noveltyScore: baselineParams.novelty_score || 85.0,
    presenterSignature: talentSig,
    timingScore: 1.0,
    calibrationFactor: baselineParams.calibration_factor !== undefined && baselineParams.calibration_factor !== null ? Number(baselineParams.calibration_factor) : 1.0,
    qcPassed: true,
  });

  const simulator = new WhatIfSimulator(baseForecast, pools);
  if (lever === "presenter") {
    const newTalentSig = mapTalentToSignature({ id: leverParams.talent_mode === "voiceover" ? "VOICEOVER" : (leverParams.talent_mode === "new_talent" ? "NEW_TALENT" : "talent_002") });
    return simulator.simulatePresenterSwap(newTalentSig);
  }
  if (lever === "timing") {
    return simulator.simulateTimingShift(Number(leverParams.new_timing_score || 1.15));
  }
  if (lever === "platform") {
    return simulator.simulatePlatformShift(leverParams.target_platform, prefetchedPools || pools, leverParams.target_calibration_factor ?? null);
  }
  if (lever === "format") {
    return simulator.simulateFormatShift(leverParams.target_content_type, prefetchedPools || pools, leverParams.target_calibration_factor ?? null);
  }
  return simulator.simulateHookVariant(leverParams.target_novelty_risk || "LOW", leverParams.target_novelty_score || 90.0);
}

