import test from "node:test";
import assert from "node:assert/strict";

import { buildHealthResponse } from "../src/lib/healthContract.js";

// RUN 4 / Step 2: Standby immediately after a deliberate idle exit.
//
// The bug: after a clean idle exit the badge stayed red SYSTEM OFFLINE for ~2
// minutes (heartbeat still fresh, worker_unavailable) before flipping to Standby.
// The worker now writes a final clean_exit heartbeat, and the contract treats
// "clean exit + provably empty queue + not online" as standby. A stale heartbeat
// without that marker (a real death) still reports offline.

const NOW = 1_800_000_000_000;

const EMPTY_QUEUE = { analysisQueued: 0, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0 };
const BUSY_QUEUE = { analysisQueued: 0, analysisRunning: 1, scraperQueued: 0, scraperRunning: 0 };
const QUEUED = { analysisQueued: 1, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0 };

function heartbeatRow(value, updatedAtMs = NOW) {
  return {
    key: "__system_worker_heartbeat",
    value,
    updated_at: new Date(updatedAtMs).toISOString(),
  };
}

function standbyValue(tsMs = NOW) {
  return {
    system_status: "SYSTEM STANDBY",
    worker: "standby",
    status: "200 OK",
    timestamp: tsMs / 1000,
    clean_exit: true,
    exited_at: tsMs / 1000,
  };
}

function build(overrides = {}) {
  return buildHealthResponse({
    databaseOk: true,
    heartbeatRow: heartbeatRow(standbyValue()),
    pauseValue: null,
    now: NOW,
    onDemandWorker: true,
    queue: EMPTY_QUEUE,
    ...overrides,
  });
}

test("a clean idle exit is standby immediately", () => {
  const result = build();
  assert.equal(result.body.worker, "standby");
  assert.equal(result.body.displayState, "standby");
  assert.equal(result.body.reason, "clean_idle_exit");
  assert.equal(result.statusCode, 200, "a healthy idle worker is not an outage");
});

test("standby is reported even while the heartbeat is still fresh", () => {
  // This is the exact ~2-minute window from the bug report.
  const result = build({ heartbeatRow: heartbeatRow(standbyValue(NOW - 5_000), NOW - 5_000) });
  assert.equal(result.body.heartbeatFreshness, "fresh");
  assert.equal(result.body.displayState, "standby");
  assert.equal(result.statusCode, 200);
});

test("standby survives a stale heartbeat", () => {
  const ts = NOW - 600_000;
  const result = build({ heartbeatRow: heartbeatRow(standbyValue(ts), ts) });
  assert.equal(result.body.displayState, "standby");
  assert.equal(result.statusCode, 200);
});

test("a stale heartbeat with a running job is offline", () => {
  const ts = NOW - 600_000;
  const result = build({
    heartbeatRow: heartbeatRow(
      { system_status: "SYSTEM ONLINE", worker: "running", status: "200 OK", timestamp: ts / 1000, clean_exit: false },
      ts,
    ),
    queue: BUSY_QUEUE,
  });
  assert.equal(result.body.displayState, "problem");
  assert.equal(result.body.worker, "offline");
  assert.equal(result.statusCode, 503);
});

test("a stale heartbeat with a stale queue is offline", () => {
  const ts = NOW - 600_000;
  const result = build({
    heartbeatRow: heartbeatRow(
      { system_status: "SYSTEM ONLINE", worker: "polling", status: "200 OK", timestamp: ts / 1000, clean_exit: false },
      ts,
    ),
    // Queued for longer than STALE_QUEUE_PROBLEM_SEC: work is waiting and nothing
    // is coming to get it, which is a real outage, not "starting".
    queue: { ...QUEUED, oldestQueuedAt: new Date(NOW - 600_000).toISOString() },
  });
  assert.equal(result.body.displayState, "problem");
  assert.equal(result.statusCode, 503);
});

test("a freshly queued item while the worker wakes is starting, not standby", () => {
  const ts = NOW - 600_000;
  const result = build({
    heartbeatRow: heartbeatRow(
      { system_status: "SYSTEM ONLINE", worker: "polling", status: "200 OK", timestamp: ts / 1000, clean_exit: false },
      ts,
    ),
    queue: { ...QUEUED, oldestQueuedAt: new Date(NOW - 5_000).toISOString() },
  });
  assert.equal(result.body.displayState, "starting");
});

test("a stale heartbeat with no marker and nothing queued is still offline", () => {
  const ts = NOW - 600_000;
  const result = build({
    heartbeatRow: heartbeatRow(
      { system_status: "SYSTEM ONLINE", worker: "polling", status: "200 OK", timestamp: ts / 1000 },
      ts,
    ),
  });
  assert.equal(result.body.displayState, "problem");
  assert.equal(result.body.worker, "offline");
  assert.equal(result.statusCode, 503);
});

test("an unknown queue cannot prove standby", () => {
  const result = build({ queue: null });
  assert.notEqual(result.body.displayState, "standby");
  assert.equal(result.statusCode, 503);
});

test("an online worker is never downgraded to standby by a stale marker", () => {
  const result = build({
    heartbeatRow: heartbeatRow({
      system_status: "SYSTEM ONLINE",
      worker: "polling",
      status: "200 OK",
      timestamp: NOW / 1000,
      clean_exit: true,
    }),
  });
  assert.equal(result.body.displayState, "online");
  assert.equal(result.body.worker, "online");
});

test("standby is visible on the public health body without leaking queue data", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const source = fs.readFileSync(path.join(root, "src", "lib", "healthService.js"), "utf8");
  const match = source.match(/PUBLIC_HEALTH_KEYS\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(match, "PUBLIC_HEALTH_KEYS must exist");
  const keys = [...match[1].matchAll(/"([a-zA-Z_]+)"/g)].map((m) => m[1]);
  assert.ok(keys.includes("worker"));
  assert.ok(keys.includes("status"));
  assert.ok(!keys.includes("queue"), "the anonymous body must not leak queue internals");
});
