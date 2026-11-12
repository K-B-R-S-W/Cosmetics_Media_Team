import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { shouldWakeForStaleQueue, wakeIfStaleQueue } from "../src/lib/staleQueueWake.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-11-12T06:00:00Z");
const queuedAt = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();

test("only a queued row older than 30 seconds triggers a wake", () => {
  assert.equal(shouldWakeForStaleQueue({ enabled: true, status: "queued", queuedAt: queuedAt(29), now: NOW }), false);
  assert.equal(shouldWakeForStaleQueue({ enabled: true, status: "queued", queuedAt: queuedAt(31), now: NOW }), true);
  assert.equal(shouldWakeForStaleQueue({ enabled: false, status: "queued", queuedAt: queuedAt(60), now: NOW }), false);
  assert.equal(shouldWakeForStaleQueue({ enabled: true, status: "running", queuedAt: queuedAt(60), now: NOW }), false);
  assert.equal(shouldWakeForStaleQueue({ enabled: true, status: "queued", queuedAt: null, now: NOW }), false);
});

test("a stale queue calls the wake once and passes the source and id", async () => {
  const calls = [];
  const result = await wakeIfStaleQueue({
    enabled: true,
    status: "queued",
    queuedAt: queuedAt(31),
    source: "analyze-stale",
    id: "job-1",
    now: NOW,
    wake: async (options) => {
      calls.push(options);
      return { started: true };
    },
  });
  assert.equal(result.woken, true);
  assert.deepEqual(calls, [{ source: "analyze-stale", id: "job-1" }]);
});

test("fresh rows do not wake", async () => {
  let calls = 0;
  const result = await wakeIfStaleQueue({
    enabled: true,
    status: "queued",
    queuedAt: queuedAt(10),
    source: "analyze-stale",
    id: "job-1",
    now: NOW,
    wake: async () => {
      calls += 1;
      return { started: true };
    },
  });
  assert.equal(result.woken, false);
  assert.equal(calls, 0);
});

test("the flag off never wakes", async () => {
  let calls = 0;
  await wakeIfStaleQueue({
    enabled: false,
    status: "queued",
    queuedAt: queuedAt(90),
    source: "competitors-stale",
    id: "run-1",
    now: NOW,
    wake: async () => {
      calls += 1;
      return { started: true };
    },
  });
  assert.equal(calls, 0);
});

test("a wake failure is swallowed and logged", async () => {
  const warnings = [];
  const result = await wakeIfStaleQueue({
    enabled: true,
    status: "queued",
    queuedAt: queuedAt(31),
    source: "competitors-stale",
    id: "run-1",
    now: NOW,
    wake: async () => {
      throw new Error("spawn failed");
    },
    logger: { warn: (message) => warnings.push(message) },
  });
  assert.equal(result.woken, false);
  assert.match(result.error, /spawn failed/);
  assert.equal(warnings.length, 1);
});

test("both routes use the stale-queue helper", () => {
  const analyze = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "analyze", "[jobId]", "status", "route.js"), "utf8");
  const competitors = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "competitors", "route.js"), "utf8");
  assert.match(analyze, /wakeIfStaleQueue/);
  assert.match(competitors, /wakeIfStaleQueue/);
});
