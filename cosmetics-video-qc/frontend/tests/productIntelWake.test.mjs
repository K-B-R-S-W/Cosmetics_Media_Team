import test from "node:test";
import assert from "node:assert/strict";

import {
  describeWakeResult,
  wakeConfiguration,
  wakeProductIntelWorker,
} from "../src/lib/productIntel/scanQueue.js";

/**
 * CHECKPOINT 17 Step 2: Product Intel wakes the ONE worker with the existing
 * `wakeWorkerSafely`. These tests cover the mapping and the call, without Fly,
 * without a database and without an environment file.
 */

test("a disabled wake says so and never claims a start", () => {
  const wake = describeWakeResult(
    { started: false, provider: "off", reason: "disabled" },
    { provider: "off" },
  );
  assert.equal(wake.enabled, false);
  assert.equal(wake.started, false);
  assert.equal(wake.already_running, false);
  assert.equal(wake.reason, "disabled");
  assert.match(wake.message, /Automatic start-up is off/);
});

test("a successful Fly start is reported as started", () => {
  const wake = describeWakeResult(
    { started: true, provider: "fly", status: 200, alreadyStarted: false },
    { provider: "fly" },
  );
  assert.deepEqual(
    { enabled: wake.enabled, started: wake.started, reason: wake.reason },
    { enabled: true, started: true, reason: "started" },
  );
  assert.equal(wake.already_running, false);
  assert.equal(wake.provider, "fly");
});

test("an already-running machine is reported as already running, not as a failure", () => {
  const wake = describeWakeResult(
    { started: true, provider: "fly", status: 409, alreadyStarted: true },
    { provider: "fly" },
  );
  assert.equal(wake.enabled, true);
  assert.equal(wake.started, true);
  assert.equal(wake.already_running, true);
  assert.equal(wake.reason, "already_running");
});

test("a failed wake carries the real reason and keeps the rows queued", () => {
  const wake = describeWakeResult(
    { started: false, provider: "fly", error: "Fly API rejected the token (HTTP 401)" },
    { provider: "fly" },
  );
  assert.equal(wake.enabled, true);
  assert.equal(wake.started, false);
  assert.equal(wake.reason, "failed");
  assert.match(wake.message, /rejected the token/);
});

test("an unstarted local wake reports its own reason", () => {
  const wake = describeWakeResult(
    { started: false, provider: "local", reason: "a worker wake is already in progress" },
    { provider: "local" },
  );
  assert.equal(wake.reason, "failed");
  assert.match(wake.message, /already in progress/);
});

test("the configuration reads ON_DEMAND_WAKE and never invents a second switch", () => {
  assert.deepEqual(wakeConfiguration({}), { enabled: false, provider: "off" });
  assert.deepEqual(wakeConfiguration({ ON_DEMAND_WAKE: "fly" }), {
    enabled: true,
    provider: "fly",
  });
  assert.deepEqual(wakeConfiguration({ ON_DEMAND_WAKE: "local" }), {
    enabled: true,
    provider: "local",
  });
});

test("wakeProductIntelWorker calls wakeWorkerSafely with the source and returns the mapping", async () => {
  const calls = [];
  const wake = await wakeProductIntelWorker({
    jobIds: ["job-1", "job-2"],
    env: { ON_DEMAND_WAKE: "fly" },
    wake: async (options) => {
      calls.push(options);
      return { started: true, provider: "fly", alreadyStarted: false };
    },
    logger: { warn() {} },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].source, "product-intel");
  assert.equal(calls[0].jobId, "job-1");
  assert.equal(wake.enabled, true);
  assert.equal(wake.started, true);
  assert.equal(wake.reason, "started");
});

test("estimate carries the real wake configuration, not a hard-coded false", async () => {
  // The estimate payload is built from live store rows; the property that
  // matters here is the wiring, so the source is read rather than a fake
  // PostgREST chain that would drift from data.js.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(
    new URL("../src/lib/productIntel/scanQueue.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /wake: wakeConfiguration\(\)/);
  assert.doesNotMatch(source, /wake_enabled/);
});
