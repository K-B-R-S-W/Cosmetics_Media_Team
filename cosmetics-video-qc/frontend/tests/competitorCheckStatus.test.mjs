import test from "node:test";
import assert from "node:assert/strict";

import {
  CHECK_STALE_QUEUE_MINUTES,
  CHECK_START_TIMEOUT_MS,
  checkRunBlocksCooldown,
  checkRunStatusMessage,
  cooldownMessage,
} from "../src/lib/competitorCheck.js";

const NOW = Date.parse("2026-11-19T00:00:00Z");
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString();

test("failed and stale queued rows never block the cooldown", () => {
  assert.equal(checkRunBlocksCooldown({ status: "failed", started_at: minutesAgo(1) }, { now: NOW }), false);
  assert.equal(checkRunBlocksCooldown({
    status: "queued", started_at: minutesAgo(CHECK_STALE_QUEUE_MINUTES + 1),
  }, { now: NOW }), false);
});

test("fresh queued, running and completed rows still block", () => {
  for (const status of ["queued", "running", "completed"]) {
    assert.equal(checkRunBlocksCooldown({ status, started_at: minutesAgo(2) }, { now: NOW }), true);
  }
});

test("a queued row exactly at the stale boundary is still fresh", () => {
  assert.equal(checkRunBlocksCooldown({
    status: "queued", started_at: minutesAgo(CHECK_STALE_QUEUE_MINUTES),
  }, { now: NOW }), true);
});

test("the dialog starts with the real queued/running/completed wording", () => {
  assert.equal(checkRunStatusMessage({ status: "queued" }), "Starting the worker…");
  assert.equal(checkRunStatusMessage({ status: "running" }), "Running the check…");
  assert.equal(checkRunStatusMessage({ status: "completed" }), "Completed");
  assert.equal(checkRunStatusMessage({ status: "failed", error_message: "interrupted" }),
    "The check was interrupted.");
});

test("the cooldown copy points at the explicit Run anyway action", () => {
  assert.match(cooldownMessage(60), /Run anyway/);
  assert.doesNotMatch(cooldownMessage(60), /Use force/);
});

test("the client stops polling a queued run after three minutes", () => {
  assert.equal(CHECK_START_TIMEOUT_MS, 3 * 60 * 1000);
});
