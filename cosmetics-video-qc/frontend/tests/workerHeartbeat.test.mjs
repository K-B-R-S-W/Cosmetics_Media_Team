import test from "node:test";
import assert from "node:assert/strict";

import { hasFreshWorkerHeartbeat, heartbeatIsFresh } from "../src/lib/workerHeartbeat.js";

const NOW = Date.parse("2026-11-12T12:00:00Z");
const row = (secondsAgo, extra = {}) => ({
  updated_at: new Date(NOW - secondsAgo * 1000).toISOString(),
  value: { system_status: "SYSTEM ONLINE", status: "200 OK", ...extra },
});

test("a heartbeat inside the stale window is fresh", () => {
  assert.equal(heartbeatIsFresh(row(30), NOW), true);
  assert.equal(heartbeatIsFresh(row(119), NOW), true);
});

test("a heartbeat older than 120 seconds is not fresh", () => {
  assert.equal(heartbeatIsFresh(row(121), NOW), false);
  assert.equal(heartbeatIsFresh(null, NOW), false);
  assert.equal(heartbeatIsFresh({ value: {} }, NOW), false);
});

test("the value timestamp is accepted as seconds or milliseconds", () => {
  const seconds = { value: { timestamp: (NOW - 10_000) / 1000 } };
  const millis = { value: { timestamp: NOW - 10_000 } };
  assert.equal(heartbeatIsFresh(seconds, NOW), true);
  assert.equal(heartbeatIsFresh(millis, NOW), true);
});

test("the Supabase guard treats a read failure as not fresh", async () => {
  const client = (result) => ({
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return result; },
      };
    },
  });
  assert.equal(await hasFreshWorkerHeartbeat(client({ data: row(10), error: null }), NOW), true);
  assert.equal(await hasFreshWorkerHeartbeat(client({ data: null, error: { message: "boom" } }), NOW), false);
});
