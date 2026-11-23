/**
 * RUN 11 / F-22: a competitor progress check is queued work.
 *
 * healthService.buildQueue counted only analysis_jobs and scraper_runs, so the
 * sidebar badge said "nothing queued" while a competitor_check_runs row was
 * waiting. Worse, the health contract's on-demand standby decision reads the queue
 * counts, and standby is only allowed when the queue is provably empty — so a live
 * check could be reported as an idle machine.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// healthService.js imports its siblings through the "@/lib/..." alias, so this
// suite needs the same module loader the other route tests use. The import must be
// dynamic: a static import would resolve before register() runs.
register("./support/jsxLoader.mjs", import.meta.url);

const { buildQueue } = await import("../src/lib/healthService.js");
const { buildHealthResponse } = await import("../src/lib/healthContract.js");

const job = (overrides = {}) => ({ id: "job", status: "queued", created_at: "2026-11-23T00:00:00Z", ...overrides });
const run = (overrides = {}) => ({ id: "run", status: "queued", started_at: "2026-11-23T00:00:00Z", ...overrides });
const check = (overrides = {}) => ({ id: "check", status: "queued", created_at: "2026-11-23T00:00:00Z", ...overrides });

test("a queued competitor check is counted", () => {
  const queue = buildQueue([], [], [check()]);
  assert.equal(queue.checkQueued, 1);
  assert.equal(queue.queuedTotal, 1);
});

test("a running competitor check is counted as running work", () => {
  const queue = buildQueue([], [], [check({ status: "running" })]);
  assert.equal(queue.checkRunning, 1);
  assert.equal(queue.runningTotal, 1);
});

test("the totals still add up the two original queues", () => {
  const queue = buildQueue(
    [job(), job({ status: "running" })],
    [run()],
    [check()],
  );
  assert.equal(queue.analysisQueued, 1);
  assert.equal(queue.analysisRunning, 1);
  assert.equal(queue.scraperQueued, 1);
  assert.equal(queue.checkQueued, 1);
  assert.equal(queue.queuedTotal, 3);
  assert.equal(queue.runningTotal, 1);
});

test("a waiting analysis job still counts as running", () => {
  const queue = buildQueue([job({ status: "waiting" })], [], []);
  assert.equal(queue.analysisRunning, 1);
  assert.equal(queue.runningTotal, 1);
});

test("an empty check list invents nothing and keeps the old shape", () => {
  const queue = buildQueue([], [], []);
  assert.equal(queue.checkQueued, 0);
  assert.equal(queue.checkRunning, 0);
  assert.equal(queue.queuedTotal, 0);
  assert.equal(queue.oldestQueuedAt, null);
});

test("the oldest queued timestamp spans all three queues", () => {
  const queue = buildQueue(
    [job({ created_at: "2026-11-23T10:00:00Z" })],
    [],
    [check({ created_at: "2026-11-23T08:00:00Z" })],
  );
  assert.equal(queue.oldestQueuedAt, "2026-11-23T08:00:00.000Z");
});

// ---------------------------------------------------------------------------
// contract: the standby decision must see the check queue
// ---------------------------------------------------------------------------
const NOW = Date.parse("2026-11-23T12:00:00Z");

function cleanExitHeartbeat() {
  return {
    updated_at: new Date(NOW - 300_000).toISOString(),
    value: {
      system_status: "SYSTEM STANDBY",
      status: "200 OK",
      clean_exit: true,
      last_poll_at: Math.floor((NOW - 300_000) / 1000),
    },
  };
}

test("a queued check keeps an on-demand worker out of standby", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    heartbeatRow: cleanExitHeartbeat(),
    queue: buildQueue([], [], [check()]),
  });

  assert.notEqual(result.body.displayState, "standby", "a waiting check is not idle");
  assert.equal(result.body.queue.checkQueued, 1);
});

test("a running check also keeps standby off", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    heartbeatRow: cleanExitHeartbeat(),
    queue: buildQueue([], [], [check({ status: "running" })]),
  });

  assert.notEqual(result.body.displayState, "standby");
});

test("a truly empty queue is still allowed to report standby (control)", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    heartbeatRow: cleanExitHeartbeat(),
    queue: buildQueue([], [], []),
  });

  assert.equal(result.body.displayState, "standby");
  assert.equal(result.statusCode, 200);
});
