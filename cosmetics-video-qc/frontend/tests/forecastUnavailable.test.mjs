/**
 * RUN 11 / F-08: "the prediction stage raised" is its own forecast state.
 *
 * The worker now stores prediction_status = "UNAVAILABLE" when the stage raised,
 * instead of "UNLOCKED" with no prediction. These tests pin the card's behaviour:
 * unavailable must lock the card with its own wording, and must never look like an
 * unlocked forecast or like a must-fix lock.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FORECAST_MUST_FIX_REASON,
  FORECAST_UNAVAILABLE_REASON,
  forecastDisplayState,
  forecastIsUnavailable,
} from "../src/lib/forecastDisplay.js";

test("UNAVAILABLE is recognised case-insensitively", () => {
  assert.equal(forecastIsUnavailable("UNAVAILABLE"), true);
  assert.equal(forecastIsUnavailable("unavailable"), true);
  assert.equal(forecastIsUnavailable("UNLOCKED"), false);
  assert.equal(forecastIsUnavailable(null), false);
});

test("a failed prediction locks the card and says why", () => {
  const state = forecastDisplayState({ prediction: null, predictionStatus: "UNAVAILABLE" });
  assert.equal(state.locked, true);
  assert.equal(state.unavailable, true);
  assert.equal(state.reason, FORECAST_UNAVAILABLE_REASON);
});

test("a failed prediction is not reported as insufficient data", () => {
  const state = forecastDisplayState({ prediction: null, predictionStatus: "UNAVAILABLE" });
  assert.equal(state.insufficient, false);
});

test("an unavailable prediction never borrows the must-fix wording", () => {
  const state = forecastDisplayState({ prediction: null, predictionStatus: "UNAVAILABLE" });
  assert.notEqual(state.reason, FORECAST_MUST_FIX_REASON);
});

test("a must-fix lock still outranks the unavailable wording", () => {
  const state = forecastDisplayState({
    isLocked: true,
    prediction: null,
    predictionStatus: "UNAVAILABLE",
  });
  assert.equal(state.locked, true);
  assert.equal(state.reason, FORECAST_MUST_FIX_REASON);
});

test("an unlocked prediction is still unlocked (control)", () => {
  const state = forecastDisplayState({
    prediction: { p25: 1, p50: 2, p75: 3 },
    predictionStatus: "UNLOCKED",
  });
  assert.equal(state.locked, false);
  assert.equal(state.unavailable, false);
  assert.equal(state.reason, null);
});
