import test from "node:test";
import assert from "node:assert/strict";

import limits from "../../shared/forecast_limits.json" with { type: "json" };
import { MIN_TIMING_SAMPLE, WHAT_IF_MIN_SAMPLE } from "../src/lib/whatIfEngine.js";

test("the frontend reads the same shared forecast thresholds as the backend", () => {
  assert.equal(limits.min_sample, 10);
  assert.equal(limits.min_timing_sample, 5);
  assert.equal(WHAT_IF_MIN_SAMPLE, limits.min_sample);
  assert.equal(MIN_TIMING_SAMPLE, limits.min_timing_sample);
});
