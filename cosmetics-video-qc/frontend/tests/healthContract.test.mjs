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
    workerKind: null, lastPollAgeSec: null, lastJobStatus: null, lastJobFinishedAt: null,
    consecutiveDegradedOrFailedJobs: 0, wakeWarning: null, busy: false,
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

test("on-demand fresh heartbeat is online and deploy pause reads paused", () => {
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
  // RUN 15 / F2-06: the status stays "degraded" (API contract unchanged) but the
  // display state is "paused", so a deliberate deploy drain is not shown as an incident.
  assert.equal(degraded.body.status, "degraded");
  assert.equal(degraded.body.reason, "deployment_paused");
  assert.equal(degraded.body.displayState, "paused");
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
    assert.deepEqual(Object.keys(result.body).sort(), [
      "busy", "consecutiveDegradedOrFailedJobs", "deployPaused", "heartbeatFreshness", "lastJobFinishedAt",
      "lastJobStatus", "lastPollAgeSec", "reason", "status", "timestamp", "version", "worker", "workerKind",
      "wakeWarning",
    ].sort());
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

// ------------------------------------------------------------------- C3 ---

const ONLINE = { system_status: "SYSTEM ONLINE", status: "200 OK" };
const withValue = (overrides) => ({
  updated_at: new Date(NOW - 10_000).toISOString(),
  value: { ...ONLINE, ...overrides },
});

test("C3 a fresh heartbeat with a stalled poll loop is an error, not online", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 151_000) / 1000, worker_kind: "fly" }),
    now: NOW,
  });
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.status, "error");
  assert.equal(result.body.reason, "poll_loop_stalled");
  assert.equal(result.body.worker, "offline");
  assert.equal(result.body.workerKind, "fly");
  assert.equal(result.body.lastPollAgeSec, 151);
});

test("C3 a poll loop within 150 seconds stays online", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 149_000) / 1000, worker_kind: "local" }),
    now: NOW,
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.worker, "online");
  assert.equal(result.body.workerKind, "local");
});

test("C3 old heartbeat rows without the new fields keep the previous behaviour", () => {
  const result = buildHealthResponse({ databaseOk: true, heartbeatRow: heartbeat(), now: NOW });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.workerKind, null);
  assert.equal(result.body.lastPollAgeSec, null);
  assert.equal(result.body.consecutiveDegradedOrFailedJobs, 0);
});

test("C3 three recent degraded or failed jobs show SYSTEM DEGRADED", () => {
  const failing = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 3_000) / 1000, consecutive_degraded_or_failed_jobs: 3 }),
    now: NOW,
    onDemandWorker: true,
    queue: queue(),
  });
  assert.equal(failing.statusCode, 200);
  assert.equal(failing.body.status, "degraded");
  assert.equal(failing.body.reason, "recent_jobs_failing");
  assert.equal(failing.body.worker, "online");
  assert.equal(failing.body.consecutiveDegradedOrFailedJobs, 3);
  assert.equal(failing.body.displayState, "degraded");

  const two = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 3_000) / 1000, consecutive_degraded_or_failed_jobs: 2 }),
    now: NOW,
  });
  assert.equal(two.body.status, "ok");
});

test("C3 a stalled poll loop is a problem in the on-demand display state", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 200_000) / 1000 }),
    now: NOW,
    onDemandWorker: true,
    queue: queue(),
  });
  assert.equal(result.body.displayState, "problem");
  assert.equal(result.body.reason, "poll_loop_stalled");
});

test("C3 worker kind is reported but the host is never exposed", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 3_000) / 1000, worker_kind: "fly", host: "private-host" }),
    now: NOW,
  });
  assert.equal(result.body.workerKind, "fly");
  assert.doesNotMatch(JSON.stringify(result.body), /private-host/);
});

test("C5 the Fly configuration warning travels through the health body", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: heartbeat(),
    now: NOW,
    wakeWarning: "Fly wake is not configured: set FLY_API_TOKEN",
  });
  assert.equal(result.body.wakeWarning, "Fly wake is not configured: set FLY_API_TOKEN");
});

// ------------------------------------------------------------------- R2-1 ---

function busyRow(startedSecondsAgo, overrides = {}) {
  return withValue({
    last_poll_at: (NOW - startedSecondsAgo * 1000) / 1000,
    active_work: {
      kind: "job",
      id: "job-1",
      started_at: (NOW - startedSecondsAgo * 1000) / 1000,
    },
    job_hard_timeout_sec: 1800,
    worker_kind: "fly",
    ...overrides,
  });
}

test("R2-1 a 5-minute job keeps the worker online and busy", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: busyRow(300),
    now: NOW,
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.reason, "ready");
  assert.equal(result.body.worker, "online");
  assert.equal(result.body.busy, true);
  assert.equal(result.body.workerKind, "fly");
});

test("R2-1 a job beyond the hard timeout plus grace is stalled, not busy", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: busyRow(1800 + 121),
    now: NOW,
  });
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.status, "error");
  assert.equal(result.body.reason, "poll_loop_stalled");
  assert.equal(result.body.worker, "offline");
  assert.equal(result.body.busy, false);
});

test("R2-1 an idle stale poll still stalls", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({ last_poll_at: (NOW - 151_000) / 1000 }),
    now: NOW,
  });
  assert.equal(result.body.reason, "poll_loop_stalled");
  assert.equal(result.body.busy, false);
});

test("R2-1 a busy worker is still degraded when recent jobs are failing", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: busyRow(300, { consecutive_degraded_or_failed_jobs: 3 }),
    now: NOW,
  });
  assert.equal(result.body.status, "degraded");
  assert.equal(result.body.reason, "recent_jobs_failing");
  assert.equal(result.body.busy, true);
});

test("R2-1 old heartbeat rows without active_work keep today's behaviour", () => {
  const result = buildHealthResponse({ databaseOk: true, heartbeatRow: heartbeat(), now: NOW });
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.busy, false);
});

// ------------------------------------------------------------------- R3-1 ---

function workRow({ kind = "job", ageSec, hardTimeoutSec, jobHardTimeoutSec }) {
  const activeWork = {
    kind,
    id: "work-1",
    started_at: (NOW - ageSec * 1000) / 1000,
  };
  if (hardTimeoutSec !== undefined) activeWork.hard_timeout_sec = hardTimeoutSec;
  const value = {
    ...ONLINE,
    last_poll_at: (NOW - ageSec * 1000) / 1000,
    active_work: activeWork,
  };
  if (jobHardTimeoutSec !== undefined) value.job_hard_timeout_sec = jobHardTimeoutSec;
  return { updated_at: new Date(NOW - 10_000).toISOString(), value };
}

function healthFor(row) {
  return buildHealthResponse({ databaseOk: true, heartbeatRow: row, now: NOW });
}

test("R3-1 a 45-minute scrape is busy, not offline", () => {
  const result = healthFor(workRow({ kind: "scraper", ageSec: 45 * 60, hardTimeoutSec: 3600 }));
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.busy, true);
  assert.equal(result.body.worker, "online");
});

test("R3-1 a scrape at 3600 s + 119 s is still busy", () => {
  const result = healthFor(workRow({ kind: "scraper", ageSec: 3600 + 119, hardTimeoutSec: 3600 }));
  assert.equal(result.body.busy, true);
  assert.equal(result.body.reason, "ready");
});

test("R3-1 a scrape at 3600 s + 121 s is a stalled poll loop", () => {
  const result = healthFor(workRow({ kind: "scraper", ageSec: 3600 + 121, hardTimeoutSec: 3600 }));
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.reason, "poll_loop_stalled");
  assert.equal(result.body.busy, false);
});

test("R3-1 a 31-minute job is busy inside its 1800 s deadline", () => {
  const result = healthFor(workRow({ kind: "job", ageSec: 31 * 60, hardTimeoutSec: 1800 }));
  assert.equal(result.body.busy, true);
  assert.equal(result.body.status, "ok");
});

test("a competitor check is busy inside its own 3600 s deadline", () => {
  const result = healthFor(workRow({
    kind: "competitor_check", ageSec: 45 * 60, hardTimeoutSec: 3600,
  }));
  assert.equal(result.body.busy, true);
  assert.equal(result.body.status, "ok");
});

test("an old competitor check row without hard_timeout_sec defaults to 3600 s", () => {
  const result = healthFor(workRow({ kind: "competitor_check", ageSec: 45 * 60 }));
  assert.equal(result.body.busy, true);
});

test("R3-1 a job at 1800 s + 121 s is a stalled poll loop", () => {
  const result = healthFor(workRow({ kind: "job", ageSec: 1800 + 121, hardTimeoutSec: 1800 }));
  assert.equal(result.body.reason, "poll_loop_stalled");
});

test("R3-1 a bogus 10-hour timeout is clamped to 4 hours", () => {
  const result = healthFor(workRow({ kind: "job", ageSec: 5 * 3600, hardTimeoutSec: 10 * 3600 }));
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.reason, "poll_loop_stalled");
  assert.equal(result.body.busy, false);
});

test("R3-1 old rows without hard_timeout_sec use the job fallback and per-kind defaults", () => {
  const jobLegacy = healthFor(workRow({
    kind: "job", ageSec: 300, jobHardTimeoutSec: 1800,
  }));
  assert.equal(jobLegacy.body.busy, true);

  const scraperDefault = healthFor(workRow({ kind: "scraper", ageSec: 45 * 60 }));
  assert.equal(scraperDefault.body.busy, true, "scrapers default to 3600 s");

  const scraperExpired = healthFor(workRow({ kind: "scraper", ageSec: 3600 + 121 }));
  assert.equal(scraperExpired.body.reason, "poll_loop_stalled");
});

// RUN 15 / F2-06: a deliberate deploy drain must not present as an incident. The API
// contract is unchanged (200, "degraded", "deployment_paused"); only the on-demand
// DISPLAY state gains "paused", and only when nothing worse already applies.
test("a deploy pause reports the unchanged API shape and a paused display state", () => {
  const paused = buildHealthResponse({
    databaseOk: true, heartbeatRow: heartbeat(), pauseValue: { paused: true }, now: NOW,
    onDemandWorker: true, queue: queue(),
  });
  assert.equal(paused.statusCode, 200);
  assert.equal(paused.body.status, "degraded");
  assert.equal(paused.body.reason, "deployment_paused");
  assert.equal(paused.body.deployPaused, true);
  assert.equal(paused.body.displayState, "paused");
});

test("a paused system with a dead worker is still a problem, not paused", () => {
  const stale = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: { updated_at: new Date(NOW - 10 * 60_000).toISOString(), value: { system_status: "SYSTEM ONLINE" } },
    pauseValue: { paused: true }, now: NOW, onDemandWorker: true, queue: queue(),
  });
  assert.equal(stale.statusCode, 503);
  assert.equal(stale.body.displayState, "problem");
});

test("a real failing streak is not relabelled by an unrelated pause value being false", () => {
  const failing = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: heartbeat({ consecutive_degraded_or_failed_jobs: 3 }),
    pauseValue: false, now: NOW, onDemandWorker: true, queue: queue(),
  });
  assert.equal(failing.body.status, "degraded");
  assert.equal(failing.body.reason, "recent_jobs_failing");
  assert.equal(failing.body.displayState, "degraded");
});

// -------------------------------------------------------------- CHECKPOINT 17 ---
// Product Intel runs on the SAME worker. The badge must show the worker as
// running while a store job is in flight and must never call that state standby.

test("CHECKPOINT 17 a fresh heartbeat with a product_intel job is online and busy", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({
      last_poll_at: (NOW - 20 * 60_000) / 1000,
      active_work: {
        kind: "product_intel",
        id: "pi-1",
        started_at: (NOW - 20 * 60_000) / 1000,
        hard_timeout_sec: 6000,
      },
      running_job_kind: "product_intel",
    }),
    now: NOW,
    onDemandWorker: true,
    queue: queue({ productIntelRunning: 1 }),
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.worker, "online");
  assert.equal(result.body.busy, true);
  // A busy worker now has its own display state, so the sidebar can show
  // "WORKER BUSY" instead of a green ONLINE that hides the inline job.
  assert.equal(result.body.displayState, "busy");
});

test("CHECKPOINT 17 a product_intel job inside its own 6000 s deadline is not a stalled poll", () => {
  const withinDeadline = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({
      last_poll_at: (NOW - 5900_000) / 1000,
      active_work: {
        kind: "product_intel",
        id: "pi-1",
        started_at: (NOW - 5900_000) / 1000,
        hard_timeout_sec: 6000,
      },
    }),
    now: NOW,
  });
  assert.equal(withinDeadline.body.busy, true);
  assert.equal(withinDeadline.body.reason, "ready");

  const beyondDeadline = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({
      last_poll_at: (NOW - 6121_000) / 1000,
      active_work: {
        kind: "product_intel",
        id: "pi-1",
        started_at: (NOW - 6121_000) / 1000,
        hard_timeout_sec: 6000,
      },
    }),
    now: NOW,
  });
  assert.equal(beyondDeadline.body.busy, false);
  assert.equal(beyondDeadline.body.reason, "poll_loop_stalled");
});

test("CHECKPOINT 17 a running product_intel job is scan_running, never standby", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue({ productIntelRunning: 1 }),
  });
  assert.equal(result.body.displayState, "scan_running");
});

test("CHECKPOINT 17 a clean-exit marker cannot hide a running product_intel job", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: withValue({
      system_status: "SYSTEM STANDBY",
      clean_exit: true,
      exited_at: NOW / 1000,
    }),
    now: NOW,
    onDemandWorker: true,
    queue: queue({ productIntelRunning: 1 }),
  });
  assert.notEqual(result.body.displayState, "standby");
});

test("CHECKPOINT 17 a queued product_intel job alone is starting, not idle", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue({
      productIntelQueued: 1,
      oldestQueuedAt: new Date(NOW - 10_000).toISOString(),
    }),
  });
  assert.equal(result.body.displayState, "starting");
});

test("CHECKPOINT 17 old queue payloads without product_intel fields keep working", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: { analysisQueued: 0, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0 },
  });
  assert.equal(result.body.queue.productIntelQueued, 0);
  assert.equal(result.body.queue.productIntelRunning, 0);
  assert.equal(result.body.displayState, "standby");
});

// ---------------------------------------------------------------- TRENDS ---
// A Trends scan is a scraper_runs row, so the badge must read it as scan work.

test("TRENDS a running Trends job is scan_running, never standby", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue({ scraperRunning: 1 }),
  });
  assert.equal(result.body.displayState, "scan_running");
  assert.notEqual(result.body.displayState, "standby");
});

test("TRENDS a queued Trends job is starting, not idle", () => {
  const result = buildHealthResponse({
    databaseOk: true,
    now: NOW,
    onDemandWorker: true,
    queue: queue({
      scraperQueued: 1,
      oldestQueuedAt: new Date(NOW - 10_000).toISOString(),
    }),
  });
  assert.equal(result.body.displayState, "starting");
});
