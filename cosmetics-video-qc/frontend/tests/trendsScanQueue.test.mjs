import test from "node:test";
import assert from "node:assert/strict";

import { enqueueTrendScan, TrendScanError } from "../src/lib/trends/scanQueue.js";
import {
  describeTrendWake,
  insertTrendJob,
  videoSaveScopeKey,
} from "../src/lib/trends/queue.js";
import {
  activeScanRun,
  reapStaleQueuedScans,
  STALE_QUEUED_SCAN_MS,
} from "../src/lib/trends/items.js";
import { cancelQueuedTrendScan } from "../src/lib/trends/cancel.js";

/**
 * STEP 1: a Trends scan is a trend_runs row PLUS a scraper_runs row of type
 * trends_scan, and then the one shared wake. These tests use a small fake of the
 * supabase chain, so no network, no database and no Fly call is made.
 */

function makeError({ code = "", message = "" } = {}) {
  return { code, message };
}

class Query {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.op = "select";
    this.payload = null;
    this.filters = [];
    this.rowLimit = null;
  }

  select() {
    return this;
  }

  insert(payload) {
    this.op = "insert";
    this.payload = payload;
    return this;
  }

  update(payload) {
    this.op = "update";
    this.payload = payload;
    return this;
  }

  eq(column, value) {
    this.filters.push(["eq", column, value]);
    return this;
  }

  in(column, values) {
    this.filters.push(["in", column, values]);
    return this;
  }

  in_(column, values) {
    return this.in(column, values);
  }

  lt(column, value) {
    this.filters.push(["lt", column, value]);
    return this;
  }

  order() {
    return this;
  }

  limit(value) {
    this.rowLimit = value;
    return this;
  }

  maybeSingle() {
    return this.then((result) => ({
      data: (result.data || [])[0] || null,
      error: result.error,
    }));
  }

  matches(row) {
    for (const [kind, column, value] of this.filters) {
      if (kind === "eq" && row[column] !== value) return false;
      if (kind === "in" && !value.includes(row[column])) return false;
      if (kind === "lt" && !(String(row[column] || "") < String(value))) return false;
    }
    return true;
  }

  then(resolve, reject) {
    const rows = this.db.tables[this.table] || (this.db.tables[this.table] = []);
    if (this.op === "select" && this.db.scraperReadError && this.table === "scraper_runs") {
      return Promise.resolve({ data: null, error: this.db.scraperReadError }).then(
        resolve,
        reject,
      );
    }
    if (this.op === "insert") {
      const failure = this.db.insertErrors[this.table];
      this.db.calls.push({ table: this.table, op: "insert", payload: this.payload });
      if (failure) {
        return Promise.resolve({ data: null, error: failure }).then(resolve, reject);
      }
      const id = `${this.table === "trend_runs" ? "run" : "job"}-${rows.length + 1}`;
      const row = { id, ...this.payload };
      rows.push(row);
      return Promise.resolve({ data: [row], error: null }).then(resolve, reject);
    }
    let selected = rows.filter((row) => this.matches(row));
    if (this.op === "update") {
      this.db.calls.push({ table: this.table, op: "update", payload: this.payload, filters: this.filters });
      for (const row of selected) Object.assign(row, this.payload);
      return Promise.resolve({ data: selected, error: null }).then(resolve, reject);
    }
    selected = selected.map((row) => ({ ...row }));
    if (this.rowLimit !== null) selected = selected.slice(0, this.rowLimit);
    return Promise.resolve({ data: selected, error: null }).then(resolve, reject);
  }
}

function fakeSupabase({ activeRuns = [], insertErrors = {}, scraperReadError = null } = {}) {
  return {
    tables: { trend_runs: activeRuns, scraper_runs: [] },
    insertErrors,
    scraperReadError,
    calls: [],
    from(table) {
      return new Query(this, table);
    },
  };
}

function baseArgs(supabase, overrides = {}) {
  return {
    supabase,
    seeds: ["skincare meme"],
    resultsPerSeed: 2,
    resultsCap: 16,
    spendCapUsd: 0.3,
    estimateUsd: 0.024,
    requestedBy: "tester@example.com",
    windowDays: 30,
    minViews: 5000,
    ...overrides,
  };
}

test("a scan writes trend_runs then a queued trends_scan row, then wakes the worker", async () => {
  const supabase = fakeSupabase();
  const wakes = [];
  const wake = async (options) => {
    wakes.push(options);
    return describeTrendWake({ started: true, provider: "fly", alreadyStarted: false });
  };

  const result = await enqueueTrendScan(baseArgs(supabase, { wake }));

  const inserts = supabase.calls.filter((call) => call.op === "insert");
  assert.equal(inserts.length, 2, "exactly the trend run and its queue row");
  assert.equal(inserts[0].table, "trend_runs");
  assert.equal(inserts[0].payload.status, "queued");
  assert.equal(inserts[1].table, "scraper_runs");

  const job = inserts[1].payload;
  assert.equal(job.run_type, "trends_scan");
  assert.equal(job.platform, "tiktok");
  assert.equal(job.status, "queued");
  assert.equal(job.source, "frontend_manual_trigger");
  assert.equal(job.scope_key, "trends_scan:tiktok:all");
  assert.deepEqual(job.details, {
    trend_run_id: "run-1",
    platform: "tiktok",
    results_per_seed: 2,
    results_cap: 16,
    spend_cap_usd: 0.3,
    window_days: 30,
    min_views: 5000,
    requested_by: "tester@example.com",
    scope_key: "trends_scan:tiktok:all",
  });

  assert.equal(wakes.length, 1);
  assert.equal(wakes[0].source, "trends-scan");
  assert.equal(wakes[0].runId, job.id);
  assert.equal(result.queue.id, job.id);
  assert.equal(result.queue.run_type, "trends_scan");
  assert.equal(result.run.status, "queued");
  assert.equal(result.wake.reason, "started");
});

test("a failed queue insert cancels the trend run and never wakes anything", async () => {
  const supabase = fakeSupabase({
    insertErrors: { scraper_runs: makeError({ code: "XX000", message: "write failed" }) },
  });
  let wakes = 0;

  await assert.rejects(
    () => enqueueTrendScan(baseArgs(supabase, { wake: async () => { wakes += 1; } })),
    (error) => error instanceof TrendScanError && error.status === 500,
  );

  const cancel = supabase.calls.find(
    (call) => call.op === "update" && call.table === "trend_runs",
  );
  assert.ok(cancel, "the trend run must be cancelled");
  assert.equal(cancel.payload.status, "cancelled");
  assert.ok(cancel.payload.finished_at);
  assert.ok(cancel.payload.error_msg);
  assert.equal(wakes, 0, "a scan that never queued must not wake the worker");
  assert.equal(supabase.tables.scraper_runs.length, 0);
});

test("a duplicate active scan cancels the new run and answers 409", async () => {
  const supabase = fakeSupabase({
    insertErrors: {
      scraper_runs: makeError({ code: "23505", message: "duplicate key value" }),
    },
  });

  await assert.rejects(
    () => enqueueTrendScan(baseArgs(supabase, { wake: async () => ({ started: true }) })),
    (error) => error instanceof TrendScanError && error.status === 409,
  );
  const cancel = supabase.calls.find(
    (call) => call.op === "update" && call.table === "trend_runs",
  );
  assert.equal(cancel.payload.status, "cancelled");
});

test("an already active scan is refused before any row is written", async () => {
  // Fresh AND linked to a live queue row: a genuinely running scan, not an orphan.
  // Built from the real clock because the enqueue checks the live state with it.
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const supabase = fakeSupabase({
    activeRuns: [{ id: "live", status: "running", created_at: startedAt, started_at: startedAt }],
  });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "running",
    details: { trend_run_id: "live" },
  });

  await assert.rejects(
    () => enqueueTrendScan(baseArgs(supabase, { wake: async () => ({ started: true }) })),
    (error) => error instanceof TrendScanError && error.status === 409,
  );
  assert.equal(supabase.calls.filter((call) => call.op === "insert").length, 0);
});

test("a failed wake keeps both rows queued and reports the real reason", async () => {
  const supabase = fakeSupabase();
  const result = await enqueueTrendScan(
    baseArgs(supabase, {
      wake: async () =>
        describeTrendWake({
          started: false,
          provider: "fly",
          error: "Fly API rejected the token (HTTP 401)",
        }),
    }),
  );

  assert.equal(supabase.tables.trend_runs[0].status, "queued");
  assert.equal(supabase.tables.scraper_runs[0].status, "queued");
  assert.equal(result.wake.reason, "failed");
  assert.match(result.wake.message, /rejected the token/);
});

test("a disabled wake says so; the rows stay queued", async () => {
  const supabase = fakeSupabase();
  const result = await enqueueTrendScan(
    baseArgs(supabase, {
      wake: async () => describeTrendWake({ started: false, provider: "off", reason: "disabled" }),
    }),
  );
  assert.equal(result.wake.enabled, false);
  assert.equal(result.wake.reason, "disabled");
  assert.match(result.wake.message, /Automatic start-up is off/);
  assert.equal(supabase.tables.scraper_runs[0].status, "queued");
});

test("the wake mapping covers started, already running, failed and off", () => {
  assert.deepEqual(
    (() => {
      const wake = describeTrendWake({ started: true, provider: "fly", alreadyStarted: false });
      return [wake.enabled, wake.started, wake.reason];
    })(),
    [true, true, "started"],
  );
  assert.equal(
    describeTrendWake({ started: true, provider: "fly", alreadyStarted: true }).reason,
    "already_running",
  );
  assert.equal(
    describeTrendWake({ started: false, provider: "fly", error: "boom" }).reason,
    "failed",
  );
  assert.equal(describeTrendWake({ started: false, provider: "local", reason: "busy" }).reason, "failed");
  assert.equal(describeTrendWake({ provider: "off" }).reason, "disabled");
  // A thrown wake can arrive with no provider; its real reason must survive.
  const thrown = describeTrendWake({ error: "Fly start failed (HTTP 500)" });
  assert.equal(thrown.reason, "failed");
  assert.match(thrown.message, /HTTP 500/);
});

test("a video save gets its own job row and a per-video scope key", async () => {
  const supabase = fakeSupabase();
  const job = await insertTrendJob(supabase, {
    runType: "trends_video_save",
    scopeKey: videoSaveScopeKey("7123456789012345678"),
    details: { video_id: "7123456789012345678", video_url: "https://www.tiktok.com/@c/video/7123456789012345678" },
    now: new Date("2026-11-30T10:00:00Z"),
  });

  assert.equal(job.error, null);
  const inserted = supabase.calls.find((call) => call.op === "insert");
  assert.equal(inserted.table, "scraper_runs");
  assert.equal(inserted.payload.run_type, "trends_video_save");
  assert.equal(inserted.payload.scope_key, "trends_video_save:tiktok:7123456789012345678");
  assert.equal(inserted.payload.details.video_id, "7123456789012345678");
  assert.equal(inserted.payload.details.scope_key, inserted.payload.scope_key);
  assert.equal(inserted.payload.started_at, "2026-11-30T10:00:00.000Z");

  // Two different videos never share a scope key; one video always does.
  assert.notEqual(
    videoSaveScopeKey("111"),
    videoSaveScopeKey("222"),
  );
  assert.equal(videoSaveScopeKey("111"), videoSaveScopeKey("111"));
});

// ------------------------------------------------------- STEP 3: stale rows ---

const NOW = Date.parse("2026-11-30T12:00:00Z");
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();

test("the stale window is exactly 15 minutes", () => {
  assert.equal(STALE_QUEUED_SCAN_MS, 15 * 60 * 1000);
});

test("a queued scan older than 15 minutes with no live job is cancelled", async () => {
  const supabase = fakeSupabase({
    activeRuns: [{ id: "orphan", status: "queued", created_at: ago(16) }],
  });

  assert.equal(await reapStaleQueuedScans(supabase, { now: NOW }), 1);
  assert.equal(supabase.tables.trend_runs[0].status, "cancelled");
  assert.match(supabase.tables.trend_runs[0].error_msg, /15 minutes/);
  assert.equal(await activeScanRun(supabase, { now: NOW }), null);
});

test("a stale queued row with a live queue row is left alone", async () => {
  const supabase = fakeSupabase({
    activeRuns: [{ id: "pending", status: "queued", created_at: ago(16) }],
  });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "queued",
    details: { trend_run_id: "pending" },
  });

  assert.equal(await reapStaleQueuedScans(supabase, { now: NOW }), 0);
  assert.equal((await activeScanRun(supabase, { now: NOW })).id, "pending");
  assert.equal(supabase.tables.trend_runs[0].status, "queued");
});

test("a recent queued row is not reaped and is returned as active", async () => {
  const supabase = fakeSupabase({
    activeRuns: [{ id: "fresh", status: "queued", created_at: ago(1) }],
  });

  assert.equal(await reapStaleQueuedScans(supabase, { now: NOW }), 0);
  assert.equal((await activeScanRun(supabase, { now: NOW })).id, "fresh");
});

test("a running row is never touched by the queued reaper", async () => {
  const supabase = fakeSupabase({
    activeRuns: [{ id: "live", status: "running", created_at: ago(120) }],
  });

  assert.equal(await reapStaleQueuedScans(supabase, { now: NOW }), 0);
  assert.equal(supabase.tables.trend_runs[0].status, "running");
});

// --------------------------------------- orphaned RUNNING scan rows (GET) ---
function runningRow({ minutesAgo = 10, id = "run-1" } = {}) {
  const startedAt = new Date(NOW - minutesAgo * 60_000).toISOString();
  return { id, status: "running", created_at: startedAt, started_at: startedAt };
}

test("a running scan with no queue row is ignored only past the hard timeout", async () => {
  // A CLI scan has no queue row either, so age alone is the evidence.
  const orphan = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 10 })] });
  assert.equal(await activeScanRun(orphan, { now: NOW }), null);
  assert.equal(orphan.tables.trend_runs[0].status, "running", "the GET writes nothing");

  const live = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 2 })] });
  assert.equal((await activeScanRun(live, { now: NOW })).id, "run-1");
});

test("a linked running row past the hard timeout is orphaned and ignored", async () => {
  // The worker is hard-killed at 240 s, so a 10-minute "running" link is dead
  // even though the 45-minute competitor-scraper rule would not touch it yet.
  const supabase = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 10 })] });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "running",
    details: { trend_run_id: "run-1" },
  });

  assert.equal(await activeScanRun(supabase, { now: NOW }), null);
  assert.equal(supabase.tables.trend_runs[0].status, "running", "the GET writes nothing");
});

test("a linked running row inside the hard timeout is still active", async () => {
  const supabase = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 2 })] });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "running",
    details: { trend_run_id: "run-1" },
  });

  assert.equal((await activeScanRun(supabase, { now: NOW })).id, "run-1");
});

test("a linked QUEUED row keeps its run active whatever its age (15-minute rule)", async () => {
  const supabase = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 60 })] });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "queued",
    details: { trend_run_id: "run-1" },
  });

  assert.equal((await activeScanRun(supabase, { now: NOW })).id, "run-1");
});

test("a running row whose queue row ended is orphaned at any age", async () => {
  const supabase = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 2 })] });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "error",
    details: { trend_run_id: "run-1" },
  });

  assert.equal(await activeScanRun(supabase, { now: NOW }), null);
});

test("a failed queue-row read never declares a running scan gone", async () => {
  const supabase = fakeSupabase({
    activeRuns: [runningRow({ minutesAgo: 60 })],
    scraperReadError: { message: "read failed" },
  });

  assert.equal((await activeScanRun(supabase, { now: NOW })).id, "run-1");
});

test("the scan start is not blocked by an orphaned running row", async () => {
  const supabase = fakeSupabase({ activeRuns: [runningRow({ minutesAgo: 60 })] });
  const result = await enqueueTrendScan(
    baseArgs(supabase, { wake: async () => describeTrendWake({ started: true, provider: "fly" }) }),
  );

  assert.equal(result.run.status, "queued");
  assert.equal(supabase.tables.scraper_runs.length, 1);
  assert.equal(supabase.tables.trend_runs[0].status, "running", "the POST does not rewrite it");
});

test("a failed live-job read never cancels a scan", async () => {
  const supabase = fakeSupabase({
    activeRuns: [{ id: "old", status: "queued", created_at: ago(30) }],
    scraperReadError: { message: "read failed" },
  });

  assert.equal(await reapStaleQueuedScans(supabase, { now: NOW }), 0);
  assert.equal(supabase.tables.trend_runs[0].status, "queued");
});

// ------------------------------------------------------------ STEP 3: cancel ---

test("a queued scan can be cancelled and its queue row is closed too", async () => {
  const supabase = fakeSupabase({
    activeRuns: [{ id: "queued-1", status: "queued", created_at: ago(1) }],
  });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "queued",
    details: { trend_run_id: "queued-1" },
  });

  const result = await cancelQueuedTrendScan({
    supabase,
    runId: "queued-1",
    user: { email: "tester@example.com" },
    now: new Date(NOW),
  });

  assert.equal(result.run.status, "cancelled");
  assert.match(result.run.error_msg, /tester@example.com/);
  assert.equal(result.jobsClosed, 1);
  assert.equal(supabase.tables.scraper_runs[0].status, "cancelled");
  assert.equal(supabase.tables.scraper_runs[0].error_msg, "Cancelled before the worker claimed it");
});

test("a running scan with a live worker cannot be cancelled", async () => {
  const supabase = fakeSupabase({
    activeRuns: [runningRow({ minutesAgo: 2, id: "live" })],
  });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "running",
    details: { trend_run_id: "live" },
  });

  const result = await cancelQueuedTrendScan({ supabase, runId: "live", now: new Date(NOW) });
  assert.equal(result.error, "not_queued");
  assert.equal(result.status, "running");
  assert.equal(supabase.tables.trend_runs[0].status, "running");
  assert.equal(supabase.tables.scraper_runs[0].status, "running");
});

test("a stale running scan can be cancelled and its dead queue row is closed", async () => {
  const supabase = fakeSupabase({
    activeRuns: [runningRow({ minutesAgo: 60, id: "stale" })],
  });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "running",
    details: { trend_run_id: "stale" },
  });

  const result = await cancelQueuedTrendScan({
    supabase,
    runId: "stale",
    user: { email: "tester@example.com" },
    now: new Date(NOW),
  });

  assert.equal(result.run.status, "cancelled");
  assert.match(result.run.error_msg, /tester@example.com/);
  assert.equal(result.jobsClosed, 1);
  assert.equal(supabase.tables.scraper_runs[0].status, "cancelled");
  assert.equal(supabase.tables.scraper_runs[0].error_msg, "Cancelled after the worker stopped");
});

test("a running scan whose queue row ended can be cancelled too", async () => {
  const supabase = fakeSupabase({
    activeRuns: [runningRow({ minutesAgo: 2, id: "stale" })],
  });
  supabase.tables.scraper_runs.push({
    id: "job-1",
    run_type: "trends_scan",
    status: "error",
    details: { trend_run_id: "stale" },
  });

  const result = await cancelQueuedTrendScan({ supabase, runId: "stale", now: new Date(NOW) });
  assert.equal(result.run.status, "cancelled");
  assert.equal(result.jobsClosed, 0, "the queue row was already closed");
});

test("cancelling an unknown scan is not found", async () => {
  const supabase = fakeSupabase();
  const result = await cancelQueuedTrendScan({ supabase, runId: "missing" });
  assert.equal(result.error, "not_found");
});

test("the platform travels on the queue row so the worker scans the right one", async () => {
  const supabase = fakeSupabase();
  const wake = async () => describeTrendWake({ started: true, provider: "fly", alreadyStarted: false });

  await enqueueTrendScan(baseArgs(supabase, { wake, platform: "youtube" }));

  const inserts = supabase.calls.filter((call) => call.op === "insert");
  assert.equal(inserts[1].table, "scraper_runs");
  assert.equal(inserts[1].payload.details.platform, "youtube");
});
