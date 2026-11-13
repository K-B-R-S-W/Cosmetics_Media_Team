import test from "node:test";
import assert from "node:assert/strict";

import {
  FALLBACK_POOL_LABEL,
  FORECAST_CLASSIFICATION_REASON,
  FORECAST_MUST_FIX_REASON,
  forecastDisplayState,
  forecastIsInsufficient,
  forecastUsesFallbackPool,
} from "../src/lib/forecastDisplay.js";

const REASON = "Not enough data to forecast: found 4 of 10 needed instagram skincare posts (own 4, competitor 0).";

test("an insufficient prediction has a plain reason and no range", () => {
  const prediction = { status: "insufficient_data", reason: REASON, p25: null, p50: null, p75: null, confidence: null };
  assert.equal(forecastIsInsufficient(prediction), true);
  const state = forecastDisplayState({ prediction });
  assert.equal(state.locked, true);
  assert.equal(state.insufficient, true);
  assert.equal(state.reason, REASON);
  assert.equal(state.fallbackPool, false);
});

test("an old fallback-pool prediction keeps its range but gets a visible label", () => {
  const prediction = {
    status: "ok",
    p25: 1000,
    p50: 4000,
    p75: 9000,
    confidence: 85,
    ownMatchTier: "fallback_pool",
    competitorMatchTier: "fallback_pool",
  };
  assert.equal(forecastUsesFallbackPool(prediction), true);
  const state = forecastDisplayState({ prediction });
  assert.equal(state.locked, false);
  assert.equal(state.fallbackPool, true);
  assert.equal(FALLBACK_POOL_LABEL, "Estimated from a built-in default pool (not real data)");
});

test("a real-pool prediction has no fallback label", () => {
  const prediction = { status: "ok", p25: 1000, p50: 4000, p75: 9000, ownMatchTier: "product_category+content_type" };
  assert.equal(forecastUsesFallbackPool(prediction), false);
  assert.equal(forecastDisplayState({ prediction }).fallbackPool, false);
});

test("must-fix and classification reasons keep their existing precedence", () => {
  assert.equal(forecastDisplayState({ isLocked: true }).reason, FORECAST_MUST_FIX_REASON);
  assert.equal(forecastDisplayState({ classificationMissing: true }).reason, FORECAST_CLASSIFICATION_REASON);
  assert.equal(
    forecastDisplayState({ prediction: { status: "insufficient_data", reason: REASON } }).reason,
    REASON,
  );
});

test("a missing prediction does not become insufficient", () => {
  assert.equal(forecastIsInsufficient(null), false);
  const state = forecastDisplayState({ prediction: null });
  assert.equal(state.locked, false);
  assert.equal(state.insufficient, false);
  assert.equal(state.reason, null);
});
