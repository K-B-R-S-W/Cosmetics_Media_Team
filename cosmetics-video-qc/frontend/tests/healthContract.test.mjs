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
