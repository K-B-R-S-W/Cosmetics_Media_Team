import test from "node:test";
import assert from "node:assert/strict";

import { estimateProfileRefresh, formatEstimateUsd } from "../src/lib/profileRefresh.js";

test("the all-active estimate matches the confirmed Free-plan prices", () => {
  const estimate = estimateProfileRefresh({ youtube: 10, facebook: 16, instagram: 17, tiktok: 17 });
  assert.equal(estimate.accounts, 60);
  assert.equal(estimate.totalUsd, 0.3961);
  assert.equal(formatEstimateUsd(estimate.totalUsd), "$0.40");
  assert.equal(estimate.byPlatform.youtube.subtotalUsd, 0.08);
  assert.equal(estimate.byPlatform.facebook.subtotalUsd, 0.192);
});

test("missing or negative counts do not inflate the estimate", () => {
  const estimate = estimateProfileRefresh({ youtube: -2, facebook: "3" });
  assert.equal(estimate.accounts, 3);
  assert.equal(estimate.totalUsd, 0.036);
});

test("the cap and per-call estimate are the worker defaults", () => {
  const estimate = estimateProfileRefresh({});
  assert.equal(estimate.capUsd, 0.5);
  assert.equal(estimate.callEstUsd, 0.008);
});
