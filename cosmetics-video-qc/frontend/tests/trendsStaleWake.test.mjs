import test from "node:test";
import assert from "node:assert/strict";

import {
  WAKE_LIMIT_MESSAGE,
  createMemoryWakeAttemptStore,
} from "../src/lib/wakeAttemptStore.js";
import { STALE_QUEUE_WAKE_MS } from "../src/lib/staleQueueWake.js";
import {
  TREND_SCAN_STALE_SOURCE,
  describeStaleWake,
  isStaleQueuedRow,
  rewakeStaleTrendScan,
} from "../src/lib/trends/staleWake.js";

const NOW = Date.parse("2026-12-03T06:00:00Z");
const quietLogger = { warn() {} };

function scanRow({ status = "queued", ageMs = STALE_QUEUE_WAKE_MS + 1000 } = {}) {
  return {
    id: "run-1",
    status,
    // The age must come from created_at: started_at is only written when the
    // worker adopts the row, so it can never make a queued row look fresh/old.
    created_at: new Date(NOW - ageMs).toISOString(),
    started_at: new Date(NOW).toISOString(),
  };
}

function deps(overrides = {}) {
  const calls = [];
  const store = createMemoryWakeAttemptStore();
  return {
    calls,
    store,
    args: {
      active: scanRow(),
      now: NOW,
      attemptStore: store,
      isHeartbeatFresh: async () => false,
      wake: async (args) => {
        calls.push(args);
        return { started: true, provider: "fly", alreadyStarted: false };
      },
      logger: quietLogger,
      ...overrides,
    },
  };
}

test("a stale queued scan wakes the worker once with the Trends stale source", async () => {
  const { args, calls } = deps();
  const wake = await rewakeStaleTrendScan(args);

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { source: TREND_SCAN_STALE_SOURCE, id: "run-1" });
  assert.equal(wake.reason, "started");
  assert.equal(wake.started, true);
});

test("a fresh queued scan does no wake and no heartbeat read", async () => {
  let heartbeats = 0;
  const { args, calls } = deps({
    active: scanRow({ ageMs: 5_000 }),
    isHeartbeatFresh: async () => {
      heartbeats += 1;
      return false;
    },
  });

  assert.equal(await rewakeStaleTrendScan(args), null);
  assert.equal(calls.length, 0);
  assert.equal(heartbeats, 0, "ordinary polls must add no heartbeat query");
});

test("a running scan does no wake, no heartbeat read and no attempt-store work", async () => {
  let heartbeats = 0;
  const store = {
    async cleanup() { throw new Error("the attempt store must not be touched"); },
    async claim() { throw new Error("the attempt store must not be touched"); },
  };
  const { args, calls } = deps({
    active: scanRow({ status: "running", ageMs: 120_000 }),
    attemptStore: store,
    isHeartbeatFresh: async () => {
      heartbeats += 1;
      return false;
    },
  });

  assert.equal(await rewakeStaleTrendScan(args), null);
  assert.equal(calls.length, 0);
  assert.equal(heartbeats, 0);
});

test("a disabled provider or worker flag skips before any heartbeat or store read", async () => {
  const store = {
    async cleanup() { throw new Error("the attempt store must not be touched"); },
    async claim() { throw new Error("the attempt store must not be touched"); },
  };
  let heartbeats = 0;
  const { args, calls } = deps({
    enabled: false,
    attemptStore: store,
    isHeartbeatFresh: async () => {
      heartbeats += 1;
      return false;
    },
  });

  assert.equal(await rewakeStaleTrendScan(args), null);
  assert.equal(calls.length, 0);
  assert.equal(heartbeats, 0);
});

test("a fresh worker heartbeat skips the wake before spending an attempt", async () => {
  const { args, calls } = deps({ isHeartbeatFresh: async () => true });
  const wake = await rewakeStaleTrendScan(args);

  assert.equal(wake, null);
  assert.equal(calls.length, 0);
  assert.equal(await args.attemptStore.count({
    source: TREND_SCAN_STALE_SOURCE,
    id: "run-1",
  }), 0);
});

test("the third spent attempt shows WAKE_LIMIT_MESSAGE and never calls Fly again", async () => {
  const { args, calls, store } = deps();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await store.claim({
      source: TREND_SCAN_STALE_SOURCE,
      id: "run-1",
      now: NOW - (4 - attempt) * 60_000,
    });
  }

  const wake = await rewakeStaleTrendScan(args);
  assert.equal(calls.length, 0);
  assert.equal(wake.reason, "wake_limit_reached");
  assert.equal(wake.message, WAKE_LIMIT_MESSAGE);
});

test("a thrown wake is swallowed and its real reason is returned", async () => {
  const { args } = deps({
    wake: async () => {
      throw new Error("Fly API rejected the token (HTTP 401)");
    },
  });

  const wake = await rewakeStaleTrendScan(args);
  assert.equal(wake.reason, "failed");
  assert.match(wake.message, /rejected the token/);
});

test("a wake that hangs is bounded and returns a failed outcome", async () => {
  const { args } = deps({ wakeIfStale: () => new Promise(() => {}), timeoutMs: 20 });
  const wake = await rewakeStaleTrendScan(args);
  assert.equal(wake.reason, "failed");
  assert.match(wake.message, /timed out/i);
});

test("staleQueuedAt uses created_at, never started_at, for a queued scan", () => {
  const row = scanRow({ ageMs: 60_000 });
  assert.equal(isStaleQueuedRow(row, NOW), true);
  // A started_at inside the stale window must not make the row fresh.
  assert.equal(isStaleQueuedRow({ ...row, started_at: new Date(NOW).toISOString() }, NOW), true);
  assert.equal(
    isStaleQueuedRow({ ...row, created_at: new Date(NOW).toISOString() }, NOW),
    false,
  );
});

test("describeStaleWake ignores skipped outcomes and maps a real failure", () => {
  assert.equal(describeStaleWake({ woken: false, reason: "heartbeat_fresh" }), null);
  assert.equal(describeStaleWake({ woken: false, reason: "not_stale" }), null);
  const failed = describeStaleWake({ woken: false, error: "Fly start failed (HTTP 500)" });
  assert.equal(failed.reason, "failed");
  assert.match(failed.message, /HTTP 500/);
});
