import test from "node:test";
import assert from "node:assert/strict";
import { computeCalibrationSummary } from "../src/lib/calibrationSummary.js";
import { errorPct } from "../src/lib/errorPct.js";

test("0-sample calibration summary returns null overallMape and null for all empty buckets", () => {
  const result = computeCalibrationSummary([], []);
  assert.equal(result.totalSamples, 0);
  assert.equal(result.overallMape, null);
  assert.equal(result.breakdown.by_presenter_tier.established.mape, null);
  assert.equal(result.breakdown.by_presenter_tier.new_presenter.mape, null);
  assert.equal(result.breakdown.by_novelty_risk.LOW.mape, null);
  assert.equal(result.breakdown.by_novelty_risk.MODERATE.mape, null);
  assert.equal(result.breakdown.by_novelty_risk.HIGH.mape, null);
  assert.equal(result.breakdown.by_timing_fit.peak.mape, null);
  assert.equal(result.breakdown.by_timing_fit.baseline.mape, null);
  assert.equal(result.breakdown.by_timing_fit.off_peak.mape, null);
});

test("calibration summary uses errorPct (|actual - p50| / p50) and leaves unpopulated buckets null", () => {
  const actualRows = [
    {
      status: "on_time",
      actual_views: 1500,
      link_generation: 1,
      prediction_runs: {
        id: "r1",
        video_id: "v1",
        platform: "tiktok",
        content_type: "product",
        p50_views: 1000,
        timing_score: 1.0,
        is_new_presenter: false,
        novelty_penalty_applied: false,
        link_generation: 1,
        is_test: false,
      },
    },
    {
      status: "on_time",
      actual_views: 500,
      link_generation: 0,
      prediction_runs: {
        id: "r2",
        video_id: "v2",
        platform: "instagram",
        content_type: "tutorial",
        p50_views: 1000,
        timing_score: 1.1,
        is_new_presenter: true,
        novelty_penalty_applied: true,
        link_generation: 0,
        is_test: false,
      },
    },
  ];

  // errorPct(1500, 1000) = 50.0 (dividing by p50=1000, NOT actual=1500 which would be 33.3)
  // errorPct(500, 1000) = 50.0 (dividing by p50=1000, NOT actual=500 which would be 100.0)
  assert.equal(errorPct(1500, 1000), 50.0);
  assert.equal(errorPct(500, 1000), 50.0);

  const result = computeCalibrationSummary(actualRows, []);
  assert.equal(result.totalSamples, 2);
  assert.equal(result.overallMape, 50.0);
  assert.equal(result.breakdown.by_presenter_tier.established.mape, 50.0);
  assert.equal(result.breakdown.by_presenter_tier.new_presenter.mape, 50.0);
  assert.equal(result.breakdown.by_novelty_risk.LOW.mape, 50.0);
  assert.equal(result.breakdown.by_novelty_risk.MODERATE.mape, 50.0);
  assert.equal(result.breakdown.by_novelty_risk.HIGH.count, 0);
  assert.equal(result.breakdown.by_novelty_risk.HIGH.mape, null);
  assert.equal(result.breakdown.by_timing_fit.off_peak.count, 0);
  assert.equal(result.breakdown.by_timing_fit.off_peak.mape, null);
  assert.equal(result.breakdown.by_platform.tiktok.mape, 50.0);
  assert.equal(result.breakdown.by_platform.instagram.mape, 50.0);
});

test("calibration summary ignores test runs, non-on_time rows, and stale link_generation", () => {
  const rows = [
    {
      status: "late",
      actual_views: 1200,
      link_generation: 0,
      prediction_runs: { id: "r1", p50_views: 1000, link_generation: 0, is_test: false },
    },
    {
      status: "on_time",
      actual_views: 1200,
      link_generation: 0,
      prediction_runs: { id: "r2", p50_views: 1000, link_generation: 1, is_test: false },
    },
    {
      status: "on_time",
      actual_views: 1200,
      link_generation: 0,
      prediction_runs: { id: "r3", p50_views: 1000, link_generation: 0, is_test: true },
    },
  ];
  const result = computeCalibrationSummary(rows, []);
  assert.equal(result.totalSamples, 0);
  assert.equal(result.overallMape, null);
});
