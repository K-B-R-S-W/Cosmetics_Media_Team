import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MIN_TIMING_SAMPLE,
  NO_FORMAT_DATA_LABEL,
  NotEnoughDataError,
  PLATFORM_COMPARISON_LABEL,
  SMALL_SAMPLE_LABEL,
  WHAT_IF_MIN_SAMPLE,
  WhatIfSimulator,
  buildAssumptions,
  computePreproductionSimulation,
  computeWhatIfScenario,
  isSmallSample,
  mapTalentToSignature,
  normalizePlatform,
  notEnoughDataReason,
  percentile,
  predictPerformance,
  resolveLegacyPresenterFallback,
  selectRealPool,
  selectedPredictionPool,
} from "../src/lib/whatIfEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const vectorPath = path.resolve(__dirname, "../../shared/test_vectors/what_if_vectors.json");
const testVectors = JSON.parse(fs.readFileSync(vectorPath, "utf-8"));

const POOL = [10000, 12000, 15000, 18000, 20000, 22000, 25000, 28000, 30000, 32000, 35000, 40000];
const THIN = [10000, 12000, 15000, 18000];
const PRESENTER = { clusterId: "talent_001", isNewPresenter: false, confidenceSpreadMultiplier: 0.8 };

function forecast(pool = POOL, extra = {}) {
  return predictPerformance({
    platform: "instagram",
    productCategory: "skincare",
    ownPostViews: pool,
    competitorPostViews: [],
    noveltyRisk: "LOW",
    presenterSignature: PRESENTER,
    timingScore: 1.0,
    calibrationFactor: 1.0,
    qcPassed: true,
    ...extra,
  });
}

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
});

test("percentile calculates exact ranks correctly", () => {
  const data = [10, 20, 30, 40, 50];
  assert.equal(percentile(data, 0), 10);
  assert.equal(percentile(data, 50), 30);
  assert.equal(percentile(data, 100), 50);
});

test("mapTalentToSignature handles unvetted, voiceover, and established talent", () => {
  assert.equal(mapTalentToSignature({ id: "NEW_TALENT" }).confidenceSpreadMultiplier, 1.45);
  assert.equal(mapTalentToSignature({ id: "VOICEOVER" }).confidenceSpreadMultiplier, 1.0);
  const est = mapTalentToSignature({ id: "talent_123", cluster_label: "Anushka" });
  assert.equal(est.confidenceSpreadMultiplier, 0.8);
  assert.equal(est.label, "Anushka");
});

test("resolveLegacyPresenterFallback distinguishes direct columns from join fallback", () => {
  assert.equal(resolveLegacyPresenterFallback({ presenter_spread_multiplier: 0.8 }, null).isLegacyFallback, false);
  assert.equal(resolveLegacyPresenterFallback({ presenter_adjustment_applied: false }, null).spreadMultiplier, 1.0);
  assert.equal(resolveLegacyPresenterFallback({ presenter_adjustment_applied: true }, { presenter_cluster_id: "c" }).spreadMultiplier, 0.8);
  assert.equal(resolveLegacyPresenterFallback({ presenter_adjustment_applied: true }, { presenter_cluster_id: null }).spreadMultiplier, 1.45);
});

test("the minimum real sample is 10 and the timing bucket minimum is 5", () => {
  assert.equal(WHAT_IF_MIN_SAMPLE, 10);
  assert.equal(MIN_TIMING_SAMPLE, 5);
});

test("selectRealPool uses own at 10+, competitor at 10+, and reports the shortfall otherwise", () => {
  assert.equal(selectRealPool({ ownPostViews: POOL, competitorPostViews: THIN }).kind, "own");
  assert.equal(selectRealPool({ ownPostViews: THIN, competitorPostViews: POOL }).kind, "competitor");
  const short = selectRealPool({ ownPostViews: THIN, competitorPostViews: [1, 2, 3] });
  assert.equal(short.kind, null);
  assert.equal(short.enough, false);
  assert.equal(short.size, 4);
  assert.match(notEnoughDataReason({ platform: "instagram", productCategory: "skincare", selected: short }), /needs at least 10/);
  assert.match(notEnoughDataReason({ platform: "instagram", productCategory: "skincare", selected: short }), /found 4/);
});

test("predictPerformance refuses a below-minimum pool instead of using a fallback", () => {
  assert.throws(
    () => forecast(THIN),
    (error) => error instanceof NotEnoughDataError && /needs at least 10/.test(error.message),
  );
});

test("predictPerformance has no 500 view floor and returns the real p25", () => {
  const result = forecast([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.ok(result.p25_views >= 0);
  assert.ok(result.p25_views < result.p50_views);
  assert.ok(result.p75_views > result.p50_views);
  assert.notEqual(result.p25_views, 500);
});

test("baseline parity with the shared Python vector (real pool only)", () => {
  const baseData = testVectors.baseline_case;
  const result = predictPerformance({
    platform: baseData.platform,
    productCategory: baseData.product_category,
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
    calibrationFactor: 1.0,
    qcPassed: true,
  });
  assert.equal(result.p25_views, baseData.expected_forecast.p25);
  assert.equal(result.p50_views, baseData.expected_forecast.p50);
  assert.equal(result.p75_views, baseData.expected_forecast.p75);
  assert.equal(result.confidence_score, baseData.expected_forecast.confidence_score);
});

test("calibration factor still scales the real median multiplicatively", () => {
  const uncalibrated = forecast(POOL, { calibrationFactor: 1.0 });
  const calibrated = forecast(POOL, { calibrationFactor: 1.2 });
  assert.ok(calibrated.p50_views > uncalibrated.p50_views);
  assert.equal(Math.round(calibrated.p50_views / 1.2), uncalibrated.p50_views);
});

test("skewed right-tail pool keeps low end above 0 and matches backend formula", () => {
  const skewed = [1000, 1200, 1500, 1800, 2000, 2200, 3000, 20000, 50000, 100000];
  const res = predictPerformance({
    platform: "tiktok",
    productCategory: "skincare",
    ownPostViews: skewed,
    competitorPostViews: [],
    noveltyRisk: "MODERATE",
    noveltyScore: 55,
    presenterSignature: { clusterId: null, isNewPresenter: true, confidenceSpreadMultiplier: 1.45 },
    timingScore: 1.0,
    calibrationFactor: 1.0,
    qcPassed: true,
  });
  assert.equal(res.p25_views, 1204);
  assert.equal(res.p50_views, 1890);
  assert.equal(res.p75_views, 19703);
  assert.ok(res.p25_views > 0);
});

test("the small-sample badge only appears near the minimum or beside a thin pool", () => {
  assert.equal(SMALL_SAMPLE_LABEL, "Estimate based on a small sample");
  assert.equal(isSmallSample({ ownMatchTier: "fallback_pool" }), true);
  assert.equal(isSmallSample({ selectedPoolSize: 10 }), true);
  assert.equal(isSmallSample({ selectedPoolSize: 19 }), true);
  assert.equal(isSmallSample({ selectedPoolSize: 20 }), false);
  assert.equal(isSmallSample({ ownPoolSize: 7, competitorPoolSize: 50, selectedPoolSize: 50 }), true);
  assert.equal(isSmallSample({ ownPoolSize: 50, competitorPoolSize: 50, selectedPoolSize: 50 }), false);
  assert.deepEqual(selectedPredictionPool({ ownPoolSize: 12, competitorPoolSize: 4 }), { kind: "own", size: 12 });
  assert.deepEqual(selectedPredictionPool({ ownPoolSize: 7, competitorPoolSize: 4 }), { kind: null, size: 7 });
});

test("presenter and hook levers are assumption cards, not forecasts", () => {
  const sim = new WhatIfSimulator(forecast(), { own_post_views: POOL, competitor_post_views: [] });
  const presenter = sim.simulatePresenterSwap(mapTalentToSignature({ id: "NEW_TALENT" }));
  assert.equal(presenter.data_status, "assumption");
  assert.equal(presenter.spread_multiplier, 1.45);
  assert.equal(presenter.p50_views, undefined);
  const hook = sim.simulateHookVariant("HIGH");
  assert.equal(hook.data_status, "assumption");
  assert.equal(hook.median_multiplier, 0.78);
  assert.equal(hook.p50_views, undefined);
  const assumptions = buildAssumptions();
  assert.ok(assumptions.length >= 6);
  assert.ok(assumptions.every((item) => item.p50_views === undefined && item.source === "assumption"));
  assert.ok(assumptions.some((item) => item.multiplier === "range ×1.45"));
  assert.ok(assumptions.some((item) => item.multiplier === "median ×0.78"));
});

test("format shift with no real format pool says No data for this format", () => {
  const sim = new WhatIfSimulator(forecast(), { own_post_views: POOL, competitor_post_views: [] });
  const result = sim.simulateFormatShift("tutorial", { own_post_views: [], competitor_post_views: [] });
  assert.equal(result.data_status, "no_data_for_format");
  assert.equal(result.delta_p50_pct, null);
  assert.equal(result.p50_views, undefined);
  assert.match(result.reason, /No data for this format/);
  assert.equal(NO_FORMAT_DATA_LABEL, "No data for this format");
});

test("format shift uses the real target pool, not a copy of the baseline", () => {
  const sim = new WhatIfSimulator(forecast(), { own_post_views: POOL, competitor_post_views: [] });
  const result = sim.simulateFormatShift("tutorial", { own_post_views: POOL.map((v) => v * 3), competitor_post_views: [] });
  assert.equal(result.data_status, "ok");
  assert.equal(result.target_pool_size, POOL.length);
  assert.ok(result.p50_views > forecast().p50_views);
});

test("platform shift with a thin target pool shows no gain and no target range", () => {
  const sim = new WhatIfSimulator(forecast(), { own_post_views: POOL, competitor_post_views: [] });
  const result = sim.simulatePlatformShift("tiktok", { own_post_views: THIN, competitor_post_views: [] });
  assert.equal(result.data_status, "not_enough_data");
  assert.equal(result.delta_p50_pct, null);
  assert.equal(result.target_range, null);
  assert.ok(result.baseline_range.p50 > 0);
  assert.match(result.reason, /needs at least 10/);
});

test("platform shift with both real pools shows ranges and multiples, never a percentage", () => {
  const sim = new WhatIfSimulator(forecast(), { own_post_views: POOL, competitor_post_views: [] });
  const result = sim.simulatePlatformShift("tiktok", { own_post_views: POOL.map((v) => v * 4), competitor_post_views: [] });
  assert.equal(result.data_status, "ok");
  assert.equal(result.delta_p50_pct, null);
  assert.ok(result.target_range.p50 > result.baseline_range.p50);
  assert.equal(result.comparison_label, PLATFORM_COMPARISON_LABEL);
  assert.equal(PLATFORM_COMPARISON_LABEL, "Different audience size, not a gain");
  assert.ok(Number.isFinite(result.baseline_multiple_of_own_median));
  assert.ok(Number.isFinite(result.target_multiple_of_own_median));
  assert.ok(Number.isFinite(result.delta_multiple));
});

test("timing shift needs a real bucket with at least 5 posts", () => {
  const sim = new WhatIfSimulator(forecast(), { own_post_views: POOL, competitor_post_views: [] });
  const missing = sim.simulateTimingShift(null, "Monday 19:00-20:00", { sampleSize: 0 });
  assert.equal(missing.data_status, "not_enough_data");
  assert.equal(missing.p50_views, undefined);
  const real = sim.simulateTimingShift(1.25, "Monday 19:00-20:00", { sampleSize: 5 });
  assert.equal(real.data_status, "ok");
  assert.equal(real.sample_size, 5);
  assert.ok(real.p50_views > 0);
  assert.equal(real.timing_score, 1.25);
});

test("computeWhatIfScenario and the Pre-Production Planner share the not-enough rules", () => {
  const report = { platform: "instagram", product_category: "skincare", repetition_risk: "LOW" };
  const short = computeWhatIfScenario({
    report,
    lever: "timing",
    leverParams: { new_timing_score: 1.2, sample_size: 10 },
    prefetchedPools: { own_post_views: THIN, competitor_post_views: [] },
  });
  assert.equal(short.data_status, "not_enough_data");
  assert.equal(short.p50_views, undefined);
  const preShort = computePreproductionSimulation({ baselineParams: { platform: "instagram" }, lever: "presenter", prefetchedPools: null });
  assert.equal(preShort.data_status, "not_enough_data");
  const preAssumption = computePreproductionSimulation({
    baselineParams: { platform: "instagram", product_category: "skincare" },
    lever: "presenter",
    leverParams: { talent_mode: "new_talent" },
    prefetchedPools: { own_post_views: POOL, competitor_post_views: [] },
  });
  assert.equal(preAssumption.data_status, "assumption");
  assert.equal(preAssumption.p50_views, undefined);
});

test("no hard-coded fallback pool, floor, or industry timing window remains in the display engine", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../src/lib/whatIfEngine.js"), "utf8");
  assert.doesNotMatch(source, /DEFAULT_OWN_VIEWS|DEFAULT_COMPETITOR_VIEWS|DEFAULT_PEAK_WINDOWS/);
  assert.doesNotMatch(source, /\[10000, 20000, 35000\]/);
  assert.doesNotMatch(source, /Math\.max\(500/);
  assert.doesNotMatch(source, /adjP25 \+ 1000/);
  assert.match(source, /forecast_limits\.json/);
  assert.match(source, /WHAT_IF_MIN_SAMPLE = Number\(forecastLimits\.min_sample\)/);
});

test("the API and UI use the real-data statuses, strict format pools, and assumptions group", () => {
  const route = fs.readFileSync(path.resolve(__dirname, "../src/app/api/what-if/route.js"), "utf8");
  const component = fs.readFileSync(path.resolve(__dirname, "../src/app/components/WhatIfSimulator.jsx"), "utf8");
  assert.match(route, /strictContentType: true/);
  assert.match(route, /MIN_TIMING_SAMPLE/);
  assert.match(route, /buildAssumptions/);
  assert.match(route, /dataStatus: "not_enough_data"/);
  assert.match(component, /data-testid="baseline-not-enough"/);
  assert.match(component, /data-testid="assumptions-group"/);
  assert.match(component, /scenario-\$\{sc\.scenario_type\}-not-enough/);
  assert.match(component, /scenario-platform-ok/);
  assert.match(component, /NO_FORMAT_DATA_LABEL/);
});
