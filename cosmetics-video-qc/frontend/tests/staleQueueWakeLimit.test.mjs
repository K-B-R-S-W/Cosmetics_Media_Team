import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { wakeIfStaleQueue } from "../src/lib/staleQueueWake.js";
import { wakeWorker } from "../src/lib/wakeWorker.js";
import {
  WAKE_ATTEMPT_LIMIT,
  createMemoryWakeAttemptStore,
  wakeAttemptKey,
  wakeLimitReached,
} from "../src/lib/wakeAttemptStore.js";

const NOW = Date.parse("2026-11-13T06:00:00Z");
const queuedAt = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();
const ENV = {
  ON_DEMAND_WAKE: "fly",
  FLY_API_TOKEN: "test-token",
  FLY_APP_NAME: "media-worker",
  FLY_MACHINE_ID: "ignored",
  FLY_WORKER_MACHINE_ID: "machine-1",
};

function countingFetch() {
  const state = { calls: 0 };
  return {
    state,
    fetchImpl: async () => {
      state.calls += 1;
      return { status: 202, text: async () => "{}" };
    },
  };
}

function poll({ now, store, fetchImpl, id = "job-1", source = "analyze-stale", heartbeat = null }) {
  return wakeIfStaleQueue({
    enabled: true,
    status: "queued",
    queuedAt: queuedAt(31),
    source,
    id,
    now,
    attemptStore: store,
    isHeartbeatFresh: heartbeat,
    wake: (options) => wakeWorker({ ...options, env: ENV, fetchImpl }),
  });
}

test("three re-wakes are allowed, spaced by 30 seconds, then the row is blocked", async () => {
  const store = createMemoryWakeAttemptStore();
  const { state, fetchImpl } = countingFetch();

  const first = await poll({ now: NOW, store, fetchImpl });
  assert.equal(first.woken, true);
  assert.equal(first.attempts, 1);
  assert.equal(state.calls, 1);

  const tooSoon = await poll({ now: NOW + 10_000, store, fetchImpl });
  assert.equal(tooSoon.woken, false);
  assert.equal(tooSoon.reason, "wake_spacing");
  assert.equal(state.calls, 1);

  const second = await poll({ now: NOW + 31_000, store, fetchImpl });
  assert.equal(second.woken, true);
  assert.equal(second.attempts, 2);
  assert.equal(state.calls, 2);

  const third = await poll({ now: NOW + 62_000, store, fetchImpl });
  assert.equal(third.woken, true);
  assert.equal(third.attempts, 3);
  assert.equal(state.calls, 3);

  const blocked = await poll({ now: NOW + 93_000, store, fetchImpl });
  assert.equal(blocked.woken, false);
  assert.equal(blocked.reason, "wake_limit_reached");
  assert.equal(blocked.attempts, WAKE_ATTEMPT_LIMIT);
  assert.equal(state.calls, 3, "no fourth Fly start call");
  assert.equal(await store.count({ source: "analyze-stale", id: "job-1" }), 3);
});

test("a fresh heartbeat skips the Fly call and spends no attempt", async () => {
  const store = createMemoryWakeAttemptStore();
  const { state, fetchImpl } = countingFetch();
  let fresh = true;

  const skipped = await poll({ now: NOW, store, fetchImpl, heartbeat: async () => fresh });
  assert.equal(skipped.woken, false);
  assert.equal(skipped.reason, "heartbeat_fresh");
  assert.equal(state.calls, 0);
  assert.equal(await store.count({ source: "analyze-stale", id: "job-1" }), 0);

  fresh = false;
  const woken = await poll({ now: NOW + 10_000, store, fetchImpl, heartbeat: async () => fresh });
  assert.equal(woken.woken, true);
  assert.equal(state.calls, 1);
  assert.equal(await store.count({ source: "analyze-stale", id: "job-1" }), 1);
});

test("the limit is per queued row, not global", async () => {
  const store = createMemoryWakeAttemptStore();
  const { state, fetchImpl } = countingFetch();

  for (const now of [NOW, NOW + 31_000, NOW + 62_000]) {
    assert.equal((await poll({ now, store, fetchImpl, id: "job-1" })).woken, true);
  }
  assert.equal((await poll({ now: NOW + 93_000, store, fetchImpl, id: "job-1" })).woken, false);

  const other = await poll({ now: NOW + 93_000, store, fetchImpl, id: "job-2" });
  assert.equal(other.woken, true);
  assert.equal(state.calls, 4, "job-2 still gets its own first attempt");
});

test("health only treats a still-queued row with three attempts as blocked", () => {
  const keys = [1, 2, 3].map((n) => wakeAttemptKey("analyze-stale", "job-1", n));
  assert.equal(wakeLimitReached({ attemptKeys: keys, queuedJobIds: ["job-1"] }), true);
  assert.equal(wakeLimitReached({ attemptKeys: keys, queuedJobIds: [] }), false, "a finished row is not red");
  assert.equal(wakeLimitReached({ attemptKeys: keys.slice(0, 2), queuedJobIds: ["job-1"] }), false);
  assert.equal(
    wakeLimitReached({ attemptKeys: keys, queuedRunIds: ["run-1"] }),
    false,
    "a source/id from another queue does not match",
  );
});

test("both stale-queue routes pass the durable attempt store", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const root = path.join(HERE, "..", "src", "app", "api");
  const analyze = fs.readFileSync(path.join(root, "analyze", "[jobId]", "status", "route.js"), "utf8");
  const competitors = fs.readFileSync(path.join(root, "competitors", "route.js"), "utf8");
  assert.match(analyze, /createSupabaseWakeAttemptStore\(supabase\)/);
  assert.match(competitors, /createSupabaseWakeAttemptStore\(supabase\)/);
});
