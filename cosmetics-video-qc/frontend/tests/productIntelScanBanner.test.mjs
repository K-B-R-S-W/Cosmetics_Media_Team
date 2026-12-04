import test from "node:test";
import assert from "node:assert/strict";

import { scanBannerState } from "../src/lib/productIntel/scanBanner.js";

/**
 * CHECKPOINT 17 Step 3: the Product Intel banner from real data.
 *
 * The old banner was driven by a build flag ("Automatic start-up is off"). These
 * tests pin the four real states and the one reassurance that may only appear
 * when nobody is going to start a worker.
 */

const queuedScan = { id: "scan-1", status: "queued" };
const runningScan = { id: "scan-1", status: "running" };
const storeRows = [{ status: "queued" }, { status: "queued" }];

test("nothing is rendered when nothing is queued or running", () => {
  assert.equal(scanBannerState({ scan: { status: "complete" }, stores: [{ status: "complete" }] }), null);
  assert.equal(scanBannerState({}), null);
  assert.equal(scanBannerState({ scan: null, stores: [] }), null);
});

test("a disabled wake says the worker is not started, with its reason and the reassurance", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    wake: {
      enabled: false,
      reason: "disabled",
      message:
        "Automatic start-up is off, so the scan waits for a worker to be started by hand.",
    },
  });
  assert.equal(banner.state, "not_started");
  assert.equal(banner.tone, "warn");
  assert.match(banner.title, /worker not started/i);
  assert.match(banner.text, /Automatic start-up is off/);
  assert.match(banner.text, /Nothing is lost/);
});

test("a failed wake says the worker is not started, with the real failure", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    wake: {
      enabled: true,
      reason: "failed",
      message: "Fly API rejected the token (HTTP 401)",
    },
  });
  assert.equal(banner.state, "not_started");
  assert.match(banner.text, /rejected the token/);
  assert.match(banner.text, /Nothing is lost/);
});

test("a start request without a heartbeat yet is Waking the worker", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    worker: { heartbeat_fresh: false, running_job_kind: null },
    wake: { enabled: true, started: true, reason: "started", message: "Worker start requested." },
  });
  assert.equal(banner.state, "waking");
  assert.match(banner.title, /Waking the worker/i);
  assert.doesNotMatch(banner.text, /Nothing is lost/);
});

test("an already-running worker is Waking, not Queued", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    wake: { enabled: true, started: true, already_running: true, reason: "already_running" },
  });
  assert.equal(banner.state, "waking");
});

test("a fresh heartbeat with a Product Intel job running is Running", () => {
  const banner = scanBannerState({
    scan: runningScan,
    stores: [{ status: "running", domain: "libertystore.lk", progress: { phase: "reading_catalogue", pages_read: 3, pages_expected: 16 } }],
    worker: { heartbeat_fresh: true, running_job_kind: "product_intel" },
  });
  assert.equal(banner.state, "running");
  assert.equal(banner.tone, "ok");
  assert.match(banner.title, /Running libertystore\.lk/);
  assert.match(banner.text, /page 4 of about 16/);
  assert.doesNotMatch(banner.text, /Nothing is lost/);
});

test("a different running job id is named, and only then is another job claimed", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    worker: {
      heartbeat_fresh: true,
      running_job_kind: "analysis",
      active_job_id: "other-job",
    },
    jobs: [{ id: "scan-job-1", status: "queued" }],
  });
  assert.equal(banner.state, "queued_behind");
  assert.match(banner.text, /another analysis job/);
});

test("a fresh heartbeat with no different job id never says another job", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    worker: { heartbeat_fresh: true, running_job_kind: "analysis", active_job_id: null },
  });
  assert.equal(banner.state, "waking");
  assert.doesNotMatch(banner.text, /another job/);
});

test("a store inside the Retry-After cooldown is Waiting, with the resume time", () => {
  const now = Date.parse("2026-12-01T10:00:00.000Z");
  const banner = scanBannerState({
    scan: runningScan,
    stores: [
      {
        status: "running",
        domain: "libertystore.lk",
        rate_limited_until: "2026-12-01T10:01:00.000Z",
      },
    ],
    worker: { heartbeat_fresh: true, running_job_kind: "product_intel" },
    now,
  });
  assert.equal(banner.state, "waiting");
  assert.equal(banner.until, "2026-12-01T10:01:00.000Z");
  assert.match(banner.text, /Resuming at/);
});

test("running wins over a failed wake when the job is provably running", () => {
  const banner = scanBannerState({
    scan: runningScan,
    stores: [{ status: "running" }],
    worker: { heartbeat_fresh: true, running_job_kind: "product_intel" },
    wake: { enabled: true, reason: "failed", message: "timed out" },
  });
  assert.equal(banner.state, "running");
});

test("no wake result and no heartbeat is Queued without the reassurance", () => {
  const banner = scanBannerState({
    scan: queuedScan,
    stores: storeRows,
    worker: null,
    wake: null,
  });
  assert.equal(banner.state, "queued");
  assert.doesNotMatch(banner.text, /Nothing is lost/);
});

test("a store row still active keeps the banner even if the parent scan looks finished", () => {
  const banner = scanBannerState({
    scan: { status: "partial" },
    stores: [{ status: "complete" }, { status: "running" }],
    worker: { heartbeat_fresh: true, running_job_kind: "product_intel" },
  });
  assert.equal(banner.state, "running");
});

test("stop_requested_at shows Stopping while the scan is active with a live worker", () => {
  const banner = scanBannerState({
    scan: { ...runningScan, stop_requested_at: "2026-12-04T10:00:00.000Z" },
    stores: [{ status: "running", domain: "libertystore.lk" }],
    worker: { heartbeat_fresh: true, running_job_kind: "product_intel" },
  });
  assert.equal(banner.state, "stopping");
  assert.equal(banner.tone, "warn");
  assert.equal(banner.title, "Stopping…");
  assert.equal(banner.text, "Finishing the current store. Products already read are kept.");
});

test("stop_requested_at with an offline worker explains the heartbeat expiry", () => {
  const banner = scanBannerState({
    scan: { ...runningScan, stop_requested_at: "2026-12-04T10:00:00.000Z" },
    stores: [{ status: "running", domain: "libertystore.lk" }],
    worker: { heartbeat_fresh: false, running_job_kind: null },
  });
  assert.equal(banner.state, "stopping");
  assert.equal(banner.tone, "warn");
  assert.equal(banner.title, "Stopping…");
  assert.equal(
    banner.text,
    "Worker is offline. The scan will close when it is back or after the heartbeat expires.",
  );
});
