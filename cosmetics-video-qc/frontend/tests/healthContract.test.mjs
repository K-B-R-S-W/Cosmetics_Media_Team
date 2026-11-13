import test from "node:test";
import assert from "node:assert/strict";
import { buildHealthResponse } from "../src/lib/healthContract.js";

const NOW = Date.parse("2026-09-28T00:00:00Z");
const heartbeat = (overrides = {}) => ({
  updated_at: new Date(NOW - 10_000).toISOString(),
  value: { system_status: "SYSTEM ONLINE", status: "200 OK", ...overrides },
});

test("health reports ready and paused-online states semantically", () => {
  const ready = buildHealthResponse({ databaseOk: true, heartbeatRow: heartbeat(), pauseValue: false, now: NOW });
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(ready.body, {
    version: 1, status: "ok", reason: "ready", worker: "online", deployPaused: false,
    heartbeatFreshness: "fresh", timestamp: "2026-09-28T00:00:00.000Z",
  });
  const paused = buildHealthResponse({ databaseOk: true, heartbeatRow: heartbeat(), pauseValue: { paused: true }, now: NOW });
  assert.equal(paused.statusCode, 200);
  assert.equal(paused.body.status, "degraded");
  assert.equal(paused.body.deployPaused, true);
});

const queue = (overrides = {}) => ({
  analysisQueued: 0,
  analysisRunning: 0,
  scraperQueued: 0,
  scraperRunning: 0,
  oldestQueuedAt: null,
  ...overrides,
});

test("on-demand standby is neutral rather than an offline failure", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue(),
  });
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.displayState, "standby");
  assert.equal(result.body.onDemandWorker, true);
});

test("on-demand queued work without a worker is starting until 180 seconds", () => {
  const freshQueue = queue({
    analysisQueued: 1,
    oldestQueuedAt: new Date(NOW - 170_000).toISOString(),
  });
  assert.equal(buildHealthResponse({ databaseOk: true, now: NOW, onDemandWorker: true, queue: freshQueue }).body.displayState, "starting");
  const staleQueue = queue({
    analysisQueued: 1,
    oldestQueuedAt: new Date(NOW - 181_000).toISOString(),
  });
  assert.equal(buildHealthResponse({ databaseOk: true, now: NOW, onDemandWorker: true, queue: staleQueue }).body.displayState, "problem");
});

test("on-demand running job with a stale heartbeat is a problem", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: { updated_at: new Date(NOW - 180_000).toISOString(), value: { system_status: "SYSTEM ONLINE", status: "200 OK", timestamp: (NOW - 180_000) / 1000 } },
    now: NOW,
    onDemandWorker: true,
    queue: queue({ analysisRunning: 1 }),
  });
  assert.equal(result.body.displayState, "problem");
});

test("a running spawned scrape is not shown offline", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue({ scraperRunning: 1 }),
  });
  assert.equal(result.body.displayState, "scan_running");
});

test("on-demand fresh heartbeat is online and deploy pause stays degraded", () => {
  const online = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: heartbeat(),
    now: NOW,
    onDemandWorker: true,
    queue: queue(),
  });
  assert.equal(online.body.displayState, "online");
  const degraded = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: heartbeat(),
    pauseValue: { paused: true },
    now: NOW,
    onDemandWorker: true,
    queue: queue(),
  });
  assert.equal(degraded.body.displayState, "degraded");
});

test("health fails closed without leaking internal heartbeat fields", () => {
  for (const result of [
    buildHealthResponse({ databaseOk: false, now: NOW }),
    buildHealthResponse({ databaseOk: true, now: NOW }),
    buildHealthResponse({
      databaseOk: true,
      heartbeatRow: { updated_at: new Date(NOW - 180_000).toISOString(), value: { system_status: "SYSTEM ONLINE", status: "200 OK", timestamp: (NOW - 180_000) / 1000 } },
      now: NOW,
    }),
    buildHealthResponse({ databaseOk: true, heartbeatRow: heartbeat({ status: "Error 500", error: "secret upstream detail" }), now: NOW }),
  ]) {
    assert.equal(result.statusCode, 503);
    assert.deepEqual(Object.keys(result.body).sort(), ["deployPaused", "heartbeatFreshness", "reason", "status", "timestamp", "version", "worker"].sort());
    assert.doesNotMatch(JSON.stringify(result.body), /secret|model|provider|path|host/i);
  }
});

test("a queued row that spent its wake attempts is a problem with a plain message", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue({ analysisQueued: 1, oldestQueuedAt: new Date(NOW - 31_000).toISOString() }),
    wakeLimitReached: true,
  });
  assert.equal(result.body.displayState, "problem");
  assert.equal(result.body.wakeLimitReached, true);
  assert.match(result.body.message, /did not start after 3 attempts/i);
});

test("a fresh heartbeat wins over a stale wake-limit marker", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: heartbeat(),
    now: NOW,
    onDemandWorker: true,
    queue: queue({ analysisQueued: 1, oldestQueuedAt: new Date(NOW - 31_000).toISOString() }),
    wakeLimitReached: true,
  });
  assert.equal(result.body.displayState, "online");
  assert.equal(result.body.wakeLimitReached, undefined);
  assert.equal(result.body.message, undefined);
});
