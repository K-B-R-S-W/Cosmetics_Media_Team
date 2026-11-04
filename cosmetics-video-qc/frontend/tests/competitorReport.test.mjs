import test from "node:test";
import assert from "node:assert/strict";

import {
  CHECK_COOLDOWN_MINUTES,
  checkStatusLabel,
  cooldownMessage,
  formatCost,
  summariseRun,
} from "../src/lib/competitorCheck.js";

test("the cooldown is a constant, not an env var", () => {
  assert.equal(CHECK_COOLDOWN_MINUTES, 60);
  assert.match(cooldownMessage(), /60 minutes/);
});

test("cost formatting never invents a number", () => {
  assert.equal(formatCost(0), "$0.0000");
  assert.equal(formatCost(0.0442), "$0.0442");
  assert.equal(formatCost(null), "not available");
  assert.equal(formatCost(undefined), "not available");
});

test("run status labels are explicit", () => {
  assert.equal(checkStatusLabel(null), "No check yet");
  assert.equal(checkStatusLabel({ status: "queued" }), "Queued");
  assert.equal(checkStatusLabel({ status: "running" }), "Running");
  assert.equal(checkStatusLabel({ status: "completed" }), "Completed");
  assert.equal(checkStatusLabel({ status: "refused" }), "Refused (cooldown)");
  assert.equal(checkStatusLabel({ status: "failed", error_message: "boom" }), "Failed: boom");
});

test("per-competitor progress marks a platform error as failed", () => {
  const rows = summariseRun({
    per_competitor_results: [
      { name: "Janet", ads_kept: 3, ads_dropped: 0, snapshots: 4, errors: [] },
      { name: "Spa Ceylon", ads_kept: 0, ads_dropped: 10, snapshots: 2, errors: ["ads/meta: boom"] },
    ],
  });
  assert.deepEqual(rows[0], { name: "Janet", state: "done", adsKept: 3, drops: 0, snapshots: 4 });
  assert.equal(rows[1].state, "failed");
});
