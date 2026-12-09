/**
 * V5 H2 — real-data-only what-if engine.
 *
 * There is no built-in view pool and no minimum-view floor. Every displayed range
 * comes from real `own_posts` / `competitor_posts` rows. When the selected real
 * pool is below WHAT_IF_MIN_SAMPLE the caller gets a data-status/reason and must
 * render "Not enough data" instead of a forecast.
 *
 * Presenter and hook levers have no measured elasticity, so they are returned as
 * assumption cards (multiplier only), never as forecast ranges.
 */

import forecastLimits from "../../../shared/forecast_limits.json" with { type: "json" };

export const WHAT_IF_MIN_SAMPLE = Number(forecastLimits.min_sample);
export const MIN_TIMING_SAMPLE = Number(forecastLimits.min_timing_sample);
export const SMALL_SAMPLE_LABEL = "Estimate based on a small sample";
export const NOT_ENOUGH_DATA_LABEL = "Not enough data";
export const NO_FORMAT_DATA_LABEL = "No data for this format";
export const PLATFORM_COMPARISON_LABEL = "Different audience size, not a gain";

export class NotEnoughDataError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "NotEnoughDataError";
    this.details = details;
  }
}

export function normalizePlatform(platform) {
  if (!platform) return "instagram";
  const p = String(platform).trim().toLowerCase();
  if (p.includes("tiktok") || p === "tt") return "tiktok";
  if (p.includes("youtube") || p.includes("shorts") || p === "yt") return "youtube";
  if (p.includes("facebook") || p.includes("fb")) return "facebook";
  return "instagram";
}

function cleanViews(values) {
  return (Array.isArray(values) ? values : [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
}

/** The pool the forecast actually uses, or the largest real pool when none is enough. */
export function selectRealPool({ ownPostViews = [], competitorPostViews = [] } = {}) {
  const own = cleanViews(ownPostViews);
  const competitor = cleanViews(competitorPostViews);
  if (own.length >= WHAT_IF_MIN_SAMPLE) {
    return { kind: "own", values: own, size: own.length, ownSize: own.length, competitorSize: competitor.length, enough: true };
  }
  if (competitor.length >= WHAT_IF_MIN_SAMPLE) {
    return { kind: "competitor", values: competitor, size: competitor.length, ownSize: own.length, competitorSize: competitor.length, enough: true };
  }
  const values = own.length >= competitor.length ? own : competitor;
  return {
    kind: null,
    values,
    size: values.length,
    ownSize: own.length,
    competitorSize: competitor.length,
    enough: false,
  };
}

export function notEnoughDataReason({
  platform = "instagram",
  productCategory = "general",
  contentType = null,
  selected = { size: 0, ownSize: 0, competitorSize: 0 },
  format = false,
} = {}) {
  const label = format
    ? `${normalizePlatform(platform)} ${productCategory} ${contentType} posts`
    : `${normalizePlatform(platform)} ${productCategory} posts`;
  const prefix = format ? `${NO_FORMAT_DATA_LABEL}: needs` : `Not enough data: needs`;
  return `${prefix} at least ${WHAT_IF_MIN_SAMPLE} ${label}, found ${selected.size} (own ${selected.ownSize}, competitor ${selected.competitorSize}).`;
}

export function selectedPredictionPool({ ownPoolSize = 0, competitorPoolSize = 0 } = {}) {
  const own = Number(ownPoolSize) || 0;
  const competitor = Number(competitorPoolSize) || 0;
  if (own >= WHAT_IF_MIN_SAMPLE) return { kind: "own", size: own };
  if (competitor >= WHAT_IF_MIN_SAMPLE) return { kind: "competitor", size: competitor };
  return { kind: null, size: Math.max(own, competitor) };
}

export function isSmallSample({
  ownMatchTier = null,
  competitorMatchTier = null,
  ownPoolSize = 0,
  competitorPoolSize = 0,
  selectedPoolSize = null,
} = {}) {
  if (String(ownMatchTier || "").toLowerCase() === "fallback_pool") return true;
  if (String(competitorMatchTier || "").toLowerCase() === "fallback_pool") return true;
  const own = Number(ownPoolSize) || 0;
  const competitor = Number(competitorPoolSize) || 0;
  const selected = Number.isFinite(Number(selectedPoolSize))
    ? Number(selectedPoolSize)
    : Math.max(own, competitor);
  if (selected < WHAT_IF_MIN_SAMPLE) return true;
  if (selected < WHAT_IF_MIN_SAMPLE * 2) return true;
  if (own > 0 && own < WHAT_IF_MIN_SAMPLE) return true;
  if (competitor > 0 && competitor < WHAT_IF_MIN_SAMPLE) return true;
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

export const DEFAULT_PRESENTER_ID = "NEW_TALENT";

export const BUILTIN_PRESENTER_OPTIONS = [
  {
    id: "NEW_TALENT",
    label: "New / Unvetted Presenter",
    cluster_label: "New Presenter",
    is_new_presenter: true,
    confidence_spread_multiplier: 1.45,
    avg_views: 0,
    sample_count: 0,
    source: "assumption",
  },
  {
    id: "VOICEOVER",
    label: "Voiceover / Product Only",
    cluster_label: "VOICEOVER",
    is_new_presenter: false,
    confidence_spread_multiplier: 1.0,
    avg_views: 0,
    sample_count: 0,
    source: "assumption",
  },
];

export function deriveDefaultPresenter(baseContext, talentOptions = []) {
  if (!baseContext) {
    return { id: DEFAULT_PRESENTER_ID, unmatched: false, unmatchedLabel: null };
  }
  if (baseContext.isNewPresenter) {
    return { id: DEFAULT_PRESENTER_ID, unmatched: false, unmatchedLabel: null };
  }
  const spread = Number(baseContext.presenterSpreadMultiplier);
  if (Number.isFinite(spread) && spread === 1.0) {
    return { id: "VOICEOVER", unmatched: false, unmatchedLabel: null };
  }
  const raw = typeof baseContext.presenterClusterId === "string"
    ? baseContext.presenterClusterId.trim()
    : "";
  if (!raw) {
    return { id: DEFAULT_PRESENTER_ID, unmatched: true, unmatchedLabel: null };
  }
  if (raw === "NEW_TALENT" || raw === "VOICEOVER") {
    return { id: raw, unmatched: false, unmatchedLabel: null };
  }
  const options = Array.isArray(talentOptions) ? talentOptions : [];
  const byId = options.find((opt) => opt && opt.id === raw);
  if (byId) {
    return { id: byId.id, unmatched: false, unmatchedLabel: null };
  }
  const byExactLabel = options.find((opt) => opt && opt.cluster_label === raw);
  if (byExactLabel) {
    return { id: byExactLabel.id, unmatched: false, unmatchedLabel: null };
  }
  const lower = raw.toLowerCase();
  const byCaseInsensitiveLabel = options.find(
    (opt) => typeof opt?.cluster_label === "string" && opt.cluster_label.trim().toLowerCase() === lower,
  );
  if (byCaseInsensitiveLabel) {
    return { id: byCaseInsensitiveLabel.id, unmatched: false, unmatchedLabel: null };
  }
  return { id: DEFAULT_PRESENTER_ID, unmatched: true, unmatchedLabel: raw };
}

export function formatPresenterApplied(signature, resolvedId = null) {
  const id = resolvedId || (signature?.isNewPresenter ? "NEW_TALENT" : signature?.clusterId || "NEW_TALENT");
  return {
    id,
    label: signature?.label || "New / Unvetted Presenter",
    multiplier: Number(signature?.confidenceSpreadMultiplier ?? 1.45),
  };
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
    return { isNewPresenter: false, spreadMultiplier: 1.0, isLegacyFallback: true, note: "Legacy analysis: Voiceover/no presenter detected." };
  }
  if (clusterId) {
    return { isNewPresenter: false, spreadMultiplier: 0.8, isLegacyFallback: true, note: "Legacy analysis: Matched talent cluster." };
  }
  return { isNewPresenter: true, spreadMultiplier: 1.45, isLegacyFallback: true, note: "Legacy analysis: New/unmatched talent." };
}

/**
 * Presenter and hook cards. They are not forecasts: no p25/p50/p75 and no delta.
 * Each card states the exact multiplier used by the engine.
 */
export function buildAssumptions() {
  return [
    {
      name: "Presenter: New / Unvetted",
      multiplier: "range ×1.45",
      median_multiplier: "×1.00",
      detail: "No measured elasticity. Only widens p25/p75; the median is unchanged.",
      source: "assumption",
    },
    {
      name: "Presenter: Voiceover / Product Only",
      multiplier: "range ×1.00",
      median_multiplier: "×1.00",
      detail: "No measured elasticity. No range change.",
      source: "assumption",
    },
    {
      name: "Presenter: Established talent",
      multiplier: "range ×0.80",
      median_multiplier: "×1.00",
      detail: "No measured elasticity. Narrows p25/p75; the median is unchanged.",
      source: "assumption",
    },
    {
      name: "Hook: Fresh angle",
      multiplier: "median ×1.00",
      median_multiplier: "×1.00",
      detail: "Novelty penalty 0%. No measured hook uplift.",
      source: "assumption",
    },
    {
      name: "Hook: Moderate overlap",
      multiplier: "median ×0.90",
      median_multiplier: "×0.90",
      detail: "Novelty penalty 10%. No measured hook elasticity.",
      source: "assumption",
    },
    {
      name: "Hook: High repetition",
      multiplier: "median ×0.78",
      median_multiplier: "×0.78",
      detail: "Novelty penalty 22%. No measured hook elasticity.",
      source: "assumption",
    },
  ];
}

export function predictPerformance({
  platform = "instagram",
  productCategory = "general",
  ownPostViews = [],
  competitorPostViews = [],
  noveltyRisk = "LOW",
  noveltyScore = 85.0,
  presenterSignature = { clusterId: null, isNewPresenter: true, confidenceSpreadMultiplier: 1.45 },
  timingScore = 1.0,
  calibrationFactor = 1.0,
  qcPassed = true,
}) {
  if (!qcPassed) {
    throw new Error("Prediction cannot be calculated while QC has unresolved Must-Fix issues.");
  }

  const selected = selectRealPool({ ownPostViews, competitorPostViews });
  if (!selected.enough) {
    throw new NotEnoughDataError(notEnoughDataReason({ platform, productCategory, selected }), {
      platform,
      productCategory,
      selected,
    });
  }
  const pool = selected.values;
  const rawP25 = percentile(pool, 25);
  const rawP50 = percentile(pool, 50);
  const rawP75 = percentile(pool, 75);

  const own = cleanViews(ownPostViews);
  const competitor = cleanViews(competitorPostViews);
  const ownBench = own.length ? percentile(own, 50) : null;
  const compBench = competitor.length ? percentile(competitor, 50) : null;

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
  // Real range only. Zero is a valid lower bound; there is no 500/1000 floor.
  const adjP25 = Math.max(0, Math.floor((rawP50 - (rawP50 - rawP25) * spreadMult) * baseMultiplier));
  const adjP75 = Math.max(adjP50, Math.floor((rawP50 + (rawP75 - rawP50) * spreadMult) * baseMultiplier));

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
    selected_pool: selected.kind,
    selected_pool_size: selected.size,
  };
}

function displayRange(forecast) {
  return { p25: forecast.p25_views, p50: forecast.p50_views, p75: forecast.p75_views };
}

function multipleOfOwnMedian(forecast, pool) {
  const median = percentile(pool, 50);
  return median > 0 ? Math.round((forecast.p50_views / median) * 100) / 100 : null;
}

export class WhatIfSimulator {
  constructor(baseForecast, basePools) {
    if (!basePools) throw new Error("basePools is required for WhatIfSimulator.");
    this.baseForecast = baseForecast;
    this.basePools = basePools;
  }

  baseSelected() {
    return selectRealPool({
      ownPostViews: this.basePools.own_post_views,
      competitorPostViews: this.basePools.competitor_post_views,
    });
  }

  assumptionForPresenter(newPresenterSignature) {
    return {
      scenario_name: `Swap Presenter to ${newPresenterSignature.clusterId || newPresenterSignature.label || "New Presenter"}`,
      scenario_type: "presenter",
      variable_changed: "presenter",
      data_status: "assumption",
      assumption: true,
      old_val: this.baseForecast.presenter_cluster_id || "Current Talent",
      new_val: newPresenterSignature.clusterId || newPresenterSignature.label || "New Presenter",
      spread_multiplier: newPresenterSignature.confidenceSpreadMultiplier,
      median_multiplier: 1.0,
      narrative: `Assumption only: presenter spread ×${newPresenterSignature.confidenceSpreadMultiplier}; median unchanged.`,
      source: "assumption",
    };
  }

  simulatePresenterSwap(newPresenterSignature) {
    return this.assumptionForPresenter(newPresenterSignature);
  }

  simulateHookVariant(targetNoveltyRisk = "LOW") {
    const penalty = targetNoveltyRisk === "HIGH" ? 0.22 : targetNoveltyRisk === "MODERATE" ? 0.1 : 0.0;
    return {
      scenario_name: `Hook Variant (${targetNoveltyRisk})`,
      scenario_type: "hook",
      variable_changed: "hook",
      data_status: "assumption",
      assumption: true,
      old_val: this.baseForecast.novelty_risk,
      new_val: targetNoveltyRisk,
      spread_multiplier: 1.0,
      median_multiplier: Math.round((1 - penalty) * 100) / 100,
      narrative: `Assumption only: novelty penalty ${Math.round(penalty * 100)}% → median ×${(1 - penalty).toFixed(2)}.`,
      source: "assumption",
    };
  }

  simulateTimingShift(newTimingScore, bucketLabel = "Time bucket", meta = {}) {
    const sampleSize = Number(meta.sampleSize || 0);
    if (sampleSize < MIN_TIMING_SAMPLE || !Number.isFinite(Number(newTimingScore))) {
      return {
        scenario_name: `Shift Timing to ${bucketLabel}`,
        scenario_type: "timing",
        variable_changed: "timing",
        data_status: "not_enough_data",
        reason: `Not enough data: needs at least ${MIN_TIMING_SAMPLE} posts in one day/hour bucket.`,
        sample_size: sampleSize,
        delta_p50_pct: null,
      };
    }
    const selected = this.baseSelected();
    if (!selected.enough) {
      return {
        scenario_name: `Shift Timing to ${bucketLabel}`,
        scenario_type: "timing",
        variable_changed: "timing",
        data_status: "not_enough_data",
        reason: notEnoughDataReason({ platform: this.baseForecast.platform, selected }),
        sample_size: sampleSize,
        delta_p50_pct: null,
      };
    }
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
      presenterSignature: activePresenter,
      timingScore: Number(newTimingScore),
      calibrationFactor: this.baseForecast.calibration_factor ?? 1.0,
      qcPassed: true,
    });
    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    return {
      scenario_name: `Shift Timing to ${bucketLabel}`,
      scenario_type: "timing",
      variable_changed: "timing",
      data_status: "ok",
      old_val: "Baseline Time",
      new_val: bucketLabel,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: simForecast.p50_views - this.baseForecast.p50_views,
      confidence_score: simForecast.confidence_score,
      sample_size: sampleSize,
      timing_score: Math.round(Number(newTimingScore) * 1000) / 1000,
      narrative: `Real ${bucketLabel} bucket (${sampleSize} posts) ×${Number(newTimingScore).toFixed(2)} timing.`,
    };
  }

  simulatePlatformShift(newPlatform, targetPools, targetCalibrationFactor = null) {
    const normPlat = normalizePlatform(newPlatform);
    const baseSelected = this.baseSelected();
    const targetSelected = selectRealPool({
      ownPostViews: targetPools?.own_post_views || [],
      competitorPostViews: targetPools?.competitor_post_views || [],
    });
    const baselineRange = {
      p25: this.baseForecast.p25_views,
      p50: this.baseForecast.p50_views,
      p75: this.baseForecast.p75_views,
    };
    if (!baseSelected.enough || !targetSelected.enough) {
      return {
        scenario_name: `Deploy on ${normPlat}`,
        scenario_type: "platform",
        variable_changed: "platform",
        data_status: "not_enough_data",
        reason: !targetSelected.enough
          ? notEnoughDataReason({ platform: normPlat, selected: targetSelected })
          : notEnoughDataReason({ platform: this.baseForecast.platform, selected: baseSelected }),
        old_val: this.baseForecast.platform,
        new_val: normPlat,
        baseline_range: baselineRange,
        target_range: null,
        target_pool_size: targetSelected.size,
        delta_p50_pct: null,
        comparison_label: PLATFORM_COMPARISON_LABEL,
      };
    }
    const activePresenter = {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };
    const targetForecast = predictPerformance({
      platform: normPlat,
      ownPostViews: targetPools.own_post_views,
      competitorPostViews: targetPools.competitor_post_views,
      noveltyRisk: this.baseForecast.novelty_risk || "LOW",
      presenterSignature: activePresenter,
      timingScore: 1.0,
      calibrationFactor: targetCalibrationFactor !== null ? targetCalibrationFactor : (this.baseForecast.calibration_factor ?? 1.0),
      qcPassed: true,
    });
    const baselineMultiple = multipleOfOwnMedian(this.baseForecast, baseSelected.values);
    const targetMultiple = multipleOfOwnMedian(targetForecast, targetSelected.values);
    return {
      scenario_name: `Deploy on ${normPlat}`,
      scenario_type: "platform",
      variable_changed: "platform",
      data_status: "ok",
      old_val: this.baseForecast.platform,
      new_val: normPlat,
      baseline_range: baselineRange,
      target_range: displayRange(targetForecast),
      target_pool_size: targetSelected.size,
      baseline_multiple_of_own_median: baselineMultiple,
      target_multiple_of_own_median: targetMultiple,
      delta_multiple: baselineMultiple ? Math.round((targetMultiple / baselineMultiple) * 100) / 100 : null,
      delta_p50_pct: null,
      confidence_score: targetForecast.confidence_score,
      comparison_label: PLATFORM_COMPARISON_LABEL,
      narrative: `${PLATFORM_COMPARISON_LABEL}. Target platform median is ${targetMultiple}× its own median; baseline is ${baselineMultiple}× its own median.`,
    };
  }

  simulateFormatShift(newContentType, targetPools, targetCalibrationFactor = null) {
    const cType = String(newContentType || "").trim().toLowerCase();
    const targetSelected = selectRealPool({
      ownPostViews: targetPools?.own_post_views || [],
      competitorPostViews: targetPools?.competitor_post_views || [],
    });
    if (!targetSelected.enough) {
      return {
        scenario_name: `Shift Format to ${cType}`,
        scenario_type: "format",
        variable_changed: "content_type",
        data_status: "no_data_for_format",
        reason: targetPools?.reason || `${NO_FORMAT_DATA_LABEL}: found ${targetSelected.size} ${this.baseForecast.platform} ${cType} posts; needs ${WHAT_IF_MIN_SAMPLE}.`,
        old_val: "Current Format",
        new_val: cType,
        target_pool_size: targetSelected.size,
        delta_p50_pct: null,
      };
    }
    const activePresenter = {
      clusterId: this.baseForecast.presenter_cluster_id,
      isNewPresenter: this.baseForecast.presenter_uncertainty_factor > 1.2,
      confidenceSpreadMultiplier: this.baseForecast.presenter_uncertainty_factor,
    };
    const simForecast = predictPerformance({
      platform: this.baseForecast.platform,
      ownPostViews: targetPools.own_post_views,
      competitorPostViews: targetPools.competitor_post_views,
      noveltyRisk: this.baseForecast.novelty_risk || "LOW",
      presenterSignature: activePresenter,
      timingScore: 1.0,
      calibrationFactor: targetCalibrationFactor !== null ? targetCalibrationFactor : (this.baseForecast.calibration_factor ?? 1.0),
      qcPassed: true,
    });
    const deltaPct = this.baseForecast.p50_views > 0
      ? Math.round(((simForecast.p50_views - this.baseForecast.p50_views) / this.baseForecast.p50_views) * 1000) / 10
      : 0.0;
    return {
      scenario_name: `Shift Format to ${cType}`,
      scenario_type: "format",
      variable_changed: "content_type",
      data_status: "ok",
      old_val: "Current Format",
      new_val: cType,
      p25_views: simForecast.p25_views,
      p50_views: simForecast.p50_views,
      p75_views: simForecast.p75_views,
      delta_p50_pct: deltaPct,
      delta_p50_views: simForecast.p50_views - this.baseForecast.p50_views,
      confidence_score: simForecast.confidence_score,
      target_pool_size: targetSelected.size,
      narrative: `Real ${cType} pool (${targetSelected.size} posts): ${simForecast.p25_views.toLocaleString()} - ${simForecast.p75_views.toLocaleString()} views.`,
    };
  }

  simulateMultiLever({ targetNoveltyRisk = "LOW", newTimingScore = 1.0, targetCalibrationFactor = 1.0 } = {}) {
    const penalty = targetNoveltyRisk === "HIGH" ? 0.22 : targetNoveltyRisk === "MODERATE" ? 0.1 : 0.0;
    const multiplier = Math.round((1 - penalty) * Number(newTimingScore) * Number(targetCalibrationFactor) * 100) / 100;
    return {
      scenario_name: "Combined Multi-Lever Optimization",
      scenario_type: "multi",
      variable_changed: "multiple",
      data_status: "assumption",
      assumption: true,
      old_val: "Baseline",
      new_val: "Assumed levers",
      median_multiplier: multiplier,
      narrative: `Assumption only: novelty ${Math.round(penalty * 100)}% × timing ${newTimingScore} × calibration ${targetCalibrationFactor} = ×${multiplier}.`,
      source: "assumption",
    };
  }

  generateMatrixScenarios({ altPlatforms = {}, altFormats = {}, timingBucket = null } = {}) {
    const scenarios = [];
    for (const [platformName, pools] of Object.entries(altPlatforms)) {
      if (normalizePlatform(platformName) !== normalizePlatform(this.baseForecast.platform)) {
        scenarios.push(this.simulatePlatformShift(platformName, pools));
      }
    }
    for (const [formatName, pools] of Object.entries(altFormats)) {
      scenarios.push(this.simulateFormatShift(formatName, pools));
    }
    if (timingBucket) {
      scenarios.push(this.simulateTimingShift(timingBucket.timing_score, timingBucket.bucket, {
        sampleSize: timingBucket.sample_size,
      }));
    } else {
      scenarios.push(this.simulateTimingShift(null, "Time bucket", { sampleSize: 0 }));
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

async function fetchRows(supabase, table, platform, { contentType, productCategory, mediaType = null, includeContentType = true } = {}) {
  const cType = includeContentType ? String(contentType || "product").trim().toLowerCase() : "";
  const pCat = String(productCategory || "").trim().toLowerCase();
  const baseSelect = table === "competitor_posts"
    ? "id, views, posted_at, content_type, product_category, media_type"
    : "id, views, posted_at, content_type, product_category";

  let query = supabase
    .from(table)
    .select(baseSelect)
    .eq("platform", normalizePlatform(platform))
    .gt("views", 0)
    .order("posted_at", { ascending: false })
    .limit(100);
  if (cType) query = query.eq("content_type", cType);
  if (pCat) query = query.eq("product_category", pCat);
  if (mediaType && table === "competitor_posts") query = query.eq("media_type", mediaType);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data || [];
}

function rowsToViews(rows) {
  return rows.map((row) => Number(row.views)).filter((value) => Number.isFinite(value) && value > 0);
}

async function fetchCascadingPool(supabase, table, platform, contentType, productCategory, { strictContentType = false, mediaType = null } = {}) {
  const attempts = [
    { tier: "product_category+content_type", productCategory },
    { tier: "content_type", productCategory: null },
  ];
  if (!strictContentType) attempts.push({ tier: "platform_only", productCategory: null, noContentType: true });

  let best = { rows: [], tier: "no_data" };
  for (const attempt of attempts) {
    const rows = await fetchRows(supabase, table, platform, {
      contentType: attempt.noContentType ? null : contentType,
      productCategory: attempt.productCategory,
      mediaType,
      includeContentType: !attempt.noContentType,
    });
    if (rows.length > best.rows.length) best = { rows, tier: attempt.tier };
    if (rows.length >= WHAT_IF_MIN_SAMPLE) return { rows, tier: attempt.tier };
  }
  return { rows: best.rows, tier: best.rows.length ? "insufficient" : "no_data" };
}

export async function fetchComparablePools(
  supabase,
  platform,
  contentType = "product",
  productCategory = "general",
  { strictContentType = false, mediaType = null } = {},
) {
  const normPlat = normalizePlatform(platform);
  const cType = String(contentType || "product").trim().toLowerCase();
  const pCat = String(productCategory || "general").trim().toLowerCase();
  let own = { rows: [], tier: "no_data" };
  let competitor = { rows: [], tier: "no_data" };
  let error = null;
  try {
    own = await fetchCascadingPool(supabase, "own_posts", normPlat, cType, pCat, { strictContentType, mediaType });
    competitor = await fetchCascadingPool(supabase, "competitor_posts", normPlat, cType, pCat, { strictContentType, mediaType });
  } catch (err) {
    error = err;
  }
  const ownViews = rowsToViews(own.rows);
  const competitorViews = rowsToViews(competitor.rows);
  const selected = selectRealPool({ ownPostViews: ownViews, competitorPostViews: competitorViews });
  const formatMode = strictContentType;
  const reason = !selected.enough
    ? notEnoughDataReason({
        platform: normPlat,
        productCategory: pCat,
        contentType: cType,
        selected,
        format: formatMode,
      })
    : null;
  return {
    own_post_views: ownViews,
    competitor_post_views: competitorViews,
    own_pool_size: ownViews.length,
    competitor_pool_size: competitorViews.length,
    own_match_tier: own.tier,
    competitor_match_tier: competitor.tier,
    matched_own_posts: own.rows,
    matched_comp_posts: competitor.rows,
    selected_pool: selected.kind,
    selected_pool_size: selected.size,
    enough: selected.enough,
    min_sample: WHAT_IF_MIN_SAMPLE,
    reason,
    error: error ? error.message : null,
  };
}

export async function getTopTimingWindows(supabase, platform = "instagram", contentType = "product", topN = 5) {
  const normPlat = normalizePlatform(platform);
  const cType = String(contentType || "product").trim().toLowerCase();
  try {
    const [{ data: ownPosts }, { data: compPosts }] = await Promise.all([
      supabase.from("own_posts").select("likes, comments, shares, views, posted_at").eq("platform", normPlat).eq("content_type", cType),
      supabase.from("competitor_posts").select("likes, comments, shares, views, posted_at").eq("platform", normPlat).eq("content_type", cType),
    ]);
    const rows = [...(ownPosts || []), ...(compPosts || [])];
    const bucketMap = {};
    let totalRate = 0;
    let totalRows = 0;
    for (const row of rows) {
      if (!row.posted_at || !row.views || Number(row.views) <= 0) continue;
      const dt = new Date(row.posted_at);
      if (Number.isNaN(dt.getTime())) continue;
      const weekday = dt.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
      const hour = dt.getUTCHours();
      const key = `${weekday}_${hour}`;
      const interactions = Number(row.likes || 0) + Number(row.comments || 0) + Number(row.shares || 0);
      const rate = interactions / Number(row.views);
      if (!bucketMap[key]) bucketMap[key] = { weekday, hour, rates: [] };
      bucketMap[key].rates.push(rate);
      totalRate += rate;
      totalRows += 1;
    }
    const baselineAvg = totalRows > 0 ? totalRate / totalRows : 0;
    const scored = [];
    for (const item of Object.values(bucketMap)) {
      if (item.rates.length < MIN_TIMING_SAMPLE) continue;
      const avg = item.rates.reduce((a, b) => a + b, 0) / item.rates.length;
      scored.push({
        weekday: item.weekday,
        hour: item.hour,
        bucket: `${item.weekday} ${String(item.hour).padStart(2, "0")}:00-${String((item.hour + 1) % 24).padStart(2, "0")}:00`,
        avg_engagement_rate: Math.round(avg * 10000) / 10000,
        sample_size: item.rates.length,
        baseline_avg_engagement_rate: Math.round(baselineAvg * 10000) / 10000,
        timing_score: baselineAvg > 0 ? Math.round((avg / baselineAvg) * 1000) / 1000 : null,
        is_industry_baseline: false,
      });
    }
    scored.sort((a, b) => b.avg_engagement_rate - a.avg_engagement_rate);
    return scored.slice(0, topN);
  } catch {
    return [];
  }
}

function basePoolsForReport(report, prefetchedPools) {
  if (prefetchedPools) return prefetchedPools;
  return {
    own_post_views: cleanViews(report?.own_post_views || []),
    competitor_post_views: cleanViews(report?.competitor_post_views || []),
    own_match_tier: "direct_report",
    competitor_match_tier: "direct_report",
  };
}

function notEnoughResult(reason, extra = {}) {
  return {
    data_status: "not_enough_data",
    reason,
    delta_p50_pct: null,
    ...extra,
  };
}

export function computeWhatIfScenario({ report, lever, leverParams = {}, prefetchedPools = null }) {
  const basePools = basePoolsForReport(report, prefetchedPools);
  const selected = selectRealPool({
    ownPostViews: basePools.own_post_views,
    competitorPostViews: basePools.competitor_post_views,
  });
  if (!selected.enough) {
    return notEnoughResult(notEnoughDataReason({
      platform: report?.platform || "instagram",
      productCategory: report?.product_category || "general",
      selected,
    }));
  }

  const baseForecast = predictPerformance({
    platform: report?.platform || "instagram",
    productCategory: report?.product_category || "general",
    ownPostViews: basePools.own_post_views,
    competitorPostViews: basePools.competitor_post_views,
    noveltyRisk: report?.repetition_risk || "LOW",
    calibrationFactor: report?.calibration_factor !== undefined && report?.calibration_factor !== null ? Number(report.calibration_factor) : 1.0,
    presenterSignature: {
      clusterId: report?.presenter_cluster_id || null,
      isNewPresenter: Boolean(report?.is_new_presenter),
      confidenceSpreadMultiplier: report?.presenter_spread_multiplier || (report?.is_new_presenter ? 1.45 : 0.8),
    },
    qcPassed: true,
  });
  const simulator = new WhatIfSimulator(baseForecast, basePools);

  if (lever === "presenter") {
    return simulator.simulatePresenterSwap(mapTalentToSignature(leverParams.talent));
  }
  if (lever === "hook") {
    return simulator.simulateHookVariant(leverParams.target_novelty_risk || "LOW");
  }
  if (lever === "timing") {
    return simulator.simulateTimingShift(
      leverParams.new_timing_score ?? null,
      leverParams.new_target_datetime_str || "Time bucket",
      { sampleSize: leverParams.sample_size || 0 },
    );
  }
  if (lever === "platform") {
    return simulator.simulatePlatformShift(
      leverParams.target_platform,
      leverParams.target_pools || prefetchedPools,
      leverParams.target_calibration_factor ?? null,
    );
  }
  if (lever === "format") {
    return simulator.simulateFormatShift(
      leverParams.target_content_type,
      leverParams.target_pools || prefetchedPools,
      leverParams.target_calibration_factor ?? null,
    );
  }
  throw new Error(`Unknown lever: ${lever}`);
}

export function computePreproductionSimulation({ baselineParams = {}, lever = "presenter", leverParams = {}, prefetchedPools = null }) {
  const pools = basePoolsForReport({}, prefetchedPools);
  const selected = selectRealPool({
    ownPostViews: pools.own_post_views,
    competitorPostViews: pools.competitor_post_views,
  });
  if (!selected.enough) {
    return notEnoughResult(notEnoughDataReason({
      platform: baselineParams.platform || "instagram",
      productCategory: baselineParams.product_category || "general",
      selected,
    }));
  }
  const talentSig = mapTalentToSignature({
    id: baselineParams.talent_mode === "voiceover" ? "VOICEOVER" : (baselineParams.talent_mode === "established" ? "established" : "NEW_TALENT"),
  });
  const baseForecast = predictPerformance({
    platform: baselineParams.platform || "instagram",
    productCategory: baselineParams.product_category || "general",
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
    return simulator.simulatePresenterSwap(mapTalentToSignature({
      id: leverParams.talent_mode === "voiceover" ? "VOICEOVER" : (leverParams.talent_mode === "new_talent" ? "NEW_TALENT" : "talent_002"),
    }));
  }
  if (lever === "timing") {
    return simulator.simulateTimingShift(leverParams.new_timing_score ?? null, leverParams.bucket || "Time bucket", {
      sampleSize: leverParams.sample_size || 0,
    });
  }
  if (lever === "platform") {
    return simulator.simulatePlatformShift(
      leverParams.target_platform,
      leverParams.target_pools || prefetchedPools,
      leverParams.target_calibration_factor ?? null,
    );
  }
  if (lever === "format") {
    return simulator.simulateFormatShift(
      leverParams.target_content_type,
      leverParams.target_pools || prefetchedPools,
      leverParams.target_calibration_factor ?? null,
    );
  }
  return simulator.simulateHookVariant(leverParams.target_novelty_risk || "LOW");
}
