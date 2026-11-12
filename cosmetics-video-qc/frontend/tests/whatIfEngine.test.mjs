import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  normalizePlatform,
  percentile,
  mapTalentToSignature,
  resolveLegacyPresenterFallback,
  predictPerformance,
  computeWhatIfScenario,
  computePreproductionSimulation,
  isSmallSample,
  selectedPredictionPool,
  SMALL_SAMPLE_LABEL,
  WhatIfSimulator,
} from "../src/lib/whatIfEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const vectorPath = path.resolve(__dirname, "../../shared/test_vectors/what_if_vectors.json");
const testVectors = JSON.parse(fs.readFileSync(vectorPath, "utf-8"));

test("normalizePlatform handles all variants correctly", () => {
  assert.equal(normalizePlatform("instagram_reels"), "instagram");
  assert.equal(normalizePlatform("IG"), "instagram");
  assert.equal(normalizePlatform("youtube_shorts"), "youtube");
  assert.equal(normalizePlatform("yt"), "youtube");
  assert.equal(normalizePlatform("tiktok"), "tiktok");
  assert.equal(normalizePlatform("TT"), "tiktok");
  assert.equal(normalizePlatform("facebook_reels"), "facebook");
  assert.equal(normalizePlatform("fb"), "facebook");
  assert.equal(normalizePlatform(null), "instagram");
  assert.equal(normalizePlatform(undefined), "instagram");
});

test("percentile calculates exact ranks correctly", () => {
  const data = [10, 20, 30, 40, 50];
  assert.equal(percentile(data, 0), 10);
  assert.equal(percentile(data, 50), 30);
  assert.equal(percentile(data, 100), 50);
});

test("mapTalentToSignature handles unvetted, voiceover, and established talent", () => {
  const newTalent = mapTalentToSignature({ id: "NEW_TALENT" });
  assert.equal(newTalent.isNewPresenter, true);
  assert.equal(newTalent.confidenceSpreadMultiplier, 1.45);

  const vo = mapTalentToSignature({ id: "VOICEOVER" });
  assert.equal(vo.isNewPresenter, false);
  assert.equal(vo.confidenceSpreadMultiplier, 1.0);

  const est = mapTalentToSignature({ id: "talent_123", cluster_label: "Anushka" });
  assert.equal(est.isNewPresenter, false);
  assert.equal(est.confidenceSpreadMultiplier, 0.8);
  assert.equal(est.label, "Anushka");
});

test("resolveLegacyPresenterFallback distinguishes direct columns from join fallback", () => {
  const directRow = { presenter_spread_multiplier: 0.8, is_new_presenter: false };
  const directRes = resolveLegacyPresenterFallback(directRow, null);
  assert.equal(directRes.spreadMultiplier, 0.8);
  assert.equal(directRes.isLegacyFallback, false);

  const legacyVo = resolveLegacyPresenterFallback({ presenter_adjustment_applied: false }, null);
  assert.equal(legacyVo.spreadMultiplier, 1.0);
  assert.equal(legacyVo.isLegacyFallback, true);

  const legacyCluster = resolveLegacyPresenterFallback(
    { presenter_adjustment_applied: true },
    { presenter_cluster_id: "cluster_xyz" }
  );
  assert.equal(legacyCluster.spreadMultiplier, 0.8);
  assert.equal(legacyCluster.isLegacyFallback, true);

  const legacyNew = resolveLegacyPresenterFallback(
    { presenter_adjustment_applied: true },
    { presenter_cluster_id: null }
  );
  assert.equal(legacyNew.spreadMultiplier, 1.45);
  assert.equal(legacyNew.isLegacyFallback, true);
});

test("Mathematical parity with Python test vectors", () => {
  const baseData = testVectors.baseline_case;
  const scenariosData = testVectors.scenarios;

  const baseReport = {
    platform: baseData.platform,
    content_type: baseData.content_type,
    product_category: baseData.product_category,
    prediction_p25_views: baseData.expected_forecast.p25,
    prediction_p50_views: baseData.expected_forecast.p50,
    prediction_p75_views: baseData.expected_forecast.p75,
    prediction_confidence_score: baseData.expected_forecast.confidence_score,
    benchmark_own_p50: baseData.expected_forecast.benchmark_own,
    benchmark_competitor_p50: baseData.expected_forecast.benchmark_competitor,
    novelty_score: baseData.novelty_result.novelty_score,
    repetition_risk: baseData.novelty_result.repetition_risk,
    timing_score: baseData.timing_score,
    presenter_spread_multiplier: baseData.presenter_signature.confidence_spread_multiplier,
    is_new_presenter: baseData.presenter_signature.is_new_presenter,
    presenter_cluster_id: baseData.presenter_signature.cluster_id,
    own_post_views: baseData.own_post_views,
    competitor_post_views: baseData.competitor_post_views,
  };

  // Scenario 1: Presenter Swap
  const s1Spec = scenariosData.presenter_swap_new_talent;
  const s1Outcome = computeWhatIfScenario({
    report: baseReport,
    lever: "presenter",
    leverParams: {
      talent: {
        id: "NEW_TALENT",
        is_new_presenter: true,
        confidence_spread_multiplier: 1.45,
      },
    },
    prefetchedPools: {
      own_post_views: baseData.own_post_views,
      competitor_post_views: baseData.competitor_post_views,
    },
  });
  assert.equal(s1Outcome.p25_views, s1Spec.expected_outcome.p25);
  assert.equal(s1Outcome.p50_views, s1Spec.expected_outcome.p50);
  assert.equal(s1Outcome.p75_views, s1Spec.expected_outcome.p75);
  assert.equal(s1Outcome.delta_p50_pct, s1Spec.expected_outcome.delta_p50_pct);
  assert.equal(s1Outcome.confidence_score, s1Spec.expected_outcome.confidence_score);

  // Scenario 2: Hook Variant
  const s2Spec = scenariosData.hook_variant_fresh;
  const s2Outcome = computeWhatIfScenario({
    report: baseReport,
    lever: "hook",
    leverParams: {
      target_novelty_risk: s2Spec.improved_novelty.repetition_risk,
      target_novelty_score: s2Spec.improved_novelty.novelty_score,
    },
    prefetchedPools: {
      own_post_views: baseData.own_post_views,
      competitor_post_views: baseData.competitor_post_views,
    },
  });
  assert.equal(s2Outcome.p25_views, s2Spec.expected_outcome.p25);
  assert.equal(s2Outcome.p50_views, s2Spec.expected_outcome.p50);
  assert.equal(s2Outcome.p75_views, s2Spec.expected_outcome.p75);
  assert.equal(s2Outcome.delta_p50_pct, s2Spec.expected_outcome.delta_p50_pct);

  // Scenario 3: Timing Shift
  const s3Spec = scenariosData.timing_shift_peak;
  const s3Outcome = computeWhatIfScenario({
    report: baseReport,
    lever: "timing",
    leverParams: {
      new_timing_score: s3Spec.new_timing_score,
    },
    prefetchedPools: {
      own_post_views: baseData.own_post_views,
      competitor_post_views: baseData.competitor_post_views,
    },
  });
  assert.equal(s3Outcome.p25_views, s3Spec.expected_outcome.p25);
  assert.equal(s3Outcome.p50_views, s3Spec.expected_outcome.p50);
  assert.equal(s3Outcome.p75_views, s3Spec.expected_outcome.p75);
  assert.equal(s3Outcome.delta_p50_pct, s3Spec.expected_outcome.delta_p50_pct);
  assert.equal(s3Outcome.delta_p50_views, s3Spec.expected_outcome.delta_p50_views);

  // Scenario 4: Platform Shift
  const s4Spec = scenariosData.platform_shift_tiktok;
  const s4Outcome = computeWhatIfScenario({
    report: baseReport,
    lever: "platform",
    leverParams: {
      target_platform: s4Spec.target_platform,
    },
    prefetchedPools: {
      own_post_views: s4Spec.target_pools.own_post_views,
      competitor_post_views: s4Spec.target_pools.competitor_post_views,
    },
  });
  assert.equal(s4Outcome.p25_views, s4Spec.expected_outcome.p25);
  assert.equal(s4Outcome.p50_views, s4Spec.expected_outcome.p50);
  assert.equal(s4Outcome.p75_views, s4Spec.expected_outcome.p75);
  assert.equal(s4Outcome.delta_p50_pct, s4Spec.expected_outcome.delta_p50_pct);
  assert.equal(s4Outcome.delta_p50_views, s4Spec.expected_outcome.delta_p50_views);

  // Scenario 5: Format Shift
  const s5Spec = scenariosData.format_shift_tutorial;
  const s5Outcome = computeWhatIfScenario({
    report: baseReport,
    lever: "format",
    leverParams: {
      target_content_type: s5Spec.target_content_type,
    },
    prefetchedPools: {
      own_post_views: s5Spec.target_pools.own_post_views,
      competitor_post_views: s5Spec.target_pools.competitor_post_views,
    },
  });
  assert.equal(s5Outcome.p25_views, s5Spec.expected_outcome.p25);
  assert.equal(s5Outcome.p50_views, s5Spec.expected_outcome.p50);
  assert.equal(s5Outcome.p75_views, s5Spec.expected_outcome.p75);
  assert.equal(s5Outcome.delta_p50_pct, s5Spec.expected_outcome.delta_p50_pct);
  assert.equal(s5Outcome.delta_p50_views, s5Spec.expected_outcome.delta_p50_views);

  // Scenario 6: Calibration Factor Scaling (Underprediction Uplift)
  const s6Spec = scenariosData.calibration_factor_underprediction;
  const s6Forecast = predictPerformance({
    platform: baseData.platform,
    ownPostViews: baseData.own_post_views,
    competitorPostViews: baseData.competitor_post_views,
    noveltyRisk: baseData.novelty_result.repetition_risk,
    noveltyScore: baseData.novelty_result.novelty_score,
    presenterSignature: {
      clusterId: baseData.presenter_signature.cluster_id,
      isNewPresenter: baseData.presenter_signature.is_new_presenter,
      confidenceSpreadMultiplier: baseData.presenter_signature.confidence_spread_multiplier,
    },
    timingScore: baseData.timing_score,
    calibrationFactor: s6Spec.calibration_factor,
    qcPassed: true,
  });
  assert.equal(s6Forecast.p25_views, s6Spec.expected_outcome.p25);
  assert.equal(s6Forecast.p50_views, s6Spec.expected_outcome.p50);
  assert.equal(s6Forecast.p75_views, s6Spec.expected_outcome.p75);

  // Scenario 7: Calibration Factor Scaling (Overprediction Discount)
  const s7Spec = scenariosData.calibration_factor_overprediction;
  const s7Forecast = predictPerformance({
    platform: baseData.platform,
    ownPostViews: baseData.own_post_views,
    competitorPostViews: baseData.competitor_post_views,
    noveltyRisk: baseData.novelty_result.repetition_risk,
    noveltyScore: baseData.novelty_result.novelty_score,
    presenterSignature: {
      clusterId: baseData.presenter_signature.cluster_id,
      isNewPresenter: baseData.presenter_signature.is_new_presenter,
      confidenceSpreadMultiplier: baseData.presenter_signature.confidence_spread_multiplier,
    },
    timingScore: baseData.timing_score,
    calibrationFactor: s7Spec.calibration_factor,
    qcPassed: true,
  });
  assert.equal(s7Forecast.p25_views, s7Spec.expected_outcome.p25);
  assert.equal(s7Forecast.p50_views, s7Spec.expected_outcome.p50);
  assert.equal(s7Forecast.p75_views, s7Spec.expected_outcome.p75);
});

test("computePreproductionSimulation executes zero-video pre-production planner", () => {
  const result = computePreproductionSimulation({
    baselineParams: {
      platform: "tiktok",
      content_type: "tutorial",
      product_category: "haircare",
      talent_mode: "voiceover",
      scheduled_weekday: "Friday",
      scheduled_hour: 19,
    },
    lever: "presenter",
    leverParams: {
      talent_mode: "new_talent",
    },
    prefetchedPools: null,
  });

  assert.equal(result.scenario_type, "presenter");
  assert.equal(result.variable_changed, "presenter");
  assert.ok(result.p50_views > 0);
  assert.ok(result.narrative.length > 0);
});

test("predictPerformance incorporates calibrationFactor multiplicative scaling", () => {
  const pool = [10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000];

  const uncalibrated = computeWhatIfScenario({
    report: {
      platform: "instagram",
      own_post_views: pool,
      prediction_p25_views: 25000,
      prediction_p50_views: 55000,
      prediction_p75_views: 85000,
      calibration_factor: 1.0,
      repetition_risk: "LOW",
    },
    lever: "timing",
    leverParams: { new_timing_score: 1.0 },
    prefetchedPools: { own_post_views: pool, competitor_post_views: pool },
  });

  const calibratedUp = computeWhatIfScenario({
    report: {
      platform: "instagram",
      own_post_views: pool,
      prediction_p25_views: 25000,
      prediction_p50_views: 55000,
      prediction_p75_views: 85000,
      calibration_factor: 1.20,
      repetition_risk: "LOW",
    },
    lever: "timing",
    leverParams: { new_timing_score: 1.0 },
    prefetchedPools: { own_post_views: pool, competitor_post_views: pool },
  });

  assert.ok(calibratedUp.p50_views > uncalibrated.p50_views);
  assert.equal(Math.round(calibratedUp.p50_views / 1.20), uncalibrated.p50_views);
});


test("small-sample label follows the retrieval tier or a small pool", () => {
  assert.equal(SMALL_SAMPLE_LABEL, "Estimate based on a small sample");
  assert.equal(isSmallSample({ ownMatchTier: "fallback_pool", ownPoolSize: 100, competitorPoolSize: 100 }), true);
  assert.equal(isSmallSample({ competitorMatchTier: "fallback_pool", ownPoolSize: 100, competitorPoolSize: 100 }), true);
  assert.equal(isSmallSample({ ownMatchTier: "platform_only", competitorMatchTier: "platform_only", ownPoolSize: 7, competitorPoolSize: 50 }), true);
  assert.equal(isSmallSample({ ownMatchTier: "platform_only", competitorMatchTier: "platform_only", ownPoolSize: 50, competitorPoolSize: 2 }), true);
  assert.equal(isSmallSample({ ownMatchTier: "platform_only", competitorMatchTier: "platform_only", ownPoolSize: 12, competitorPoolSize: 4 }), false);
  assert.equal(isSmallSample({}), true);
  assert.deepEqual(selectedPredictionPool({ ownPoolSize: 12, competitorPoolSize: 4 }), { kind: "own", size: 12 });
  assert.deepEqual(selectedPredictionPool({ ownPoolSize: 7, competitorPoolSize: 4 }), { kind: "competitor", size: 4 });
});

test("format-shift cards are identical when their pools and calibration are identical", () => {
  const pools = {
    own_post_views: [10000, 12000, 15000, 18000, 20000, 22000, 25000, 28000, 30000, 32000, 35000, 40000],
    competitor_post_views: [12000, 16000, 20000, 24000, 28000],
  };
  const baseForecast = predictPerformance({
    platform: "instagram",
    ownPostViews: pools.own_post_views,
    competitorPostViews: pools.competitor_post_views,
    noveltyRisk: "LOW",
    noveltyScore: 85,
    presenterSignature: { clusterId: "talent_001", isNewPresenter: false, confidenceSpreadMultiplier: 0.8 },
    timingScore: 1.0,
    calibrationFactor: 1.0,
    qcPassed: true,
  });
  const simulator = new WhatIfSimulator(baseForecast, pools);
  const tutorial = simulator.simulateFormatShift("tutorial", pools, 1.0);
  const ugc = simulator.simulateFormatShift("ugc_review", pools, 1.0);
  // simulateFormatShift never reads the format name except for the label. The
  // numbers differ only when the fetched target pools or calibration differ.
  assert.equal(tutorial.p50_views, ugc.p50_views);
  assert.equal(tutorial.delta_p50_pct, ugc.delta_p50_pct);
  assert.notEqual(tutorial.scenario_name, ugc.scenario_name);
});

test("presenter shifts share a median because presenter only changes spread and confidence", () => {
  const pools = {
    own_post_views: [10000, 12000, 15000, 18000, 20000, 22000, 25000, 28000, 30000, 32000, 35000, 40000],
    competitor_post_views: [12000, 16000, 20000, 24000, 28000],
  };
  const baseForecast = predictPerformance({
    platform: "instagram",
    ownPostViews: pools.own_post_views,
    competitorPostViews: pools.competitor_post_views,
    noveltyRisk: "LOW",
    noveltyScore: 85,
    presenterSignature: { clusterId: "talent_001", isNewPresenter: false, confidenceSpreadMultiplier: 0.8 },
    timingScore: 1.0,
    calibrationFactor: 1.0,
    qcPassed: true,
  });
  const simulator = new WhatIfSimulator(baseForecast, pools);
  const newTalent = simulator.simulatePresenterSwap(mapTalentToSignature({ id: "NEW_TALENT" }));
  const voiceover = simulator.simulatePresenterSwap(mapTalentToSignature({ id: "VOICEOVER" }));
  assert.equal(newTalent.p50_views, voiceover.p50_views);
  assert.notEqual(newTalent.p75_views, voiceover.p75_views);
  assert.notEqual(newTalent.confidence_score, voiceover.confidence_score);
});

test("the simulator renders the small-sample label and the API exposes pool sizes", () => {
  const component = fs.readFileSync(
    path.resolve(__dirname, "../src/app/components/WhatIfSimulator.jsx"),
    "utf8",
  );
  const route = fs.readFileSync(
    path.resolve(__dirname, "../src/app/api/what-if/route.js"),
    "utf8",
  );
  assert.match(component, /data-testid="small-sample-label"/);
  assert.match(component, /SMALL_SAMPLE_LABEL/);
  assert.match(route, /ownPoolSize:/);
  assert.match(route, /competitorPoolSize:/);
});
