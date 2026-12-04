import test from "node:test";
import assert from "node:assert/strict";

import { HEARTBEAT_STALE_MS } from "../src/lib/healthContract.js";
import { isJobHeartbeatStale, stopScan } from "../src/lib/productIntel/scanQueue.js";

function createFakeSupabase({
  scans = [],
  storeScans = [],
  jobs = [],
  settings = [],
  onBeforeJobClose = null,
} = {}) {
  const tables = {
    product_intel_scans: scans.map((row) => ({ ...row })),
    product_intel_store_scans: storeScans.map((row) => ({ ...row })),
    product_intel_scan_jobs: jobs.map((row) => ({ ...row })),
    settings: settings.map((row) => ({ ...row })),
    product_intel_data_epoch: [{ id: 1, epoch: 1 }],
  };
  const rpcCalls = [];

  function matches(row, filters) {
    return filters.every(({ op, column, value }) => {
      if (op === "eq") return String(row[column]) === String(value);
      if (op === "in") return value.map(String).includes(String(row[column]));
      return true;
    });
  }

  function from(table) {
    const state = {
      op: "select",
      payload: null,
      filters: [],
    };
    const execute = () => {
      const rows = tables[table] || [];
      if (state.op === "update") {
        if (
          table === "product_intel_scan_jobs"
          && state.payload?.status === "stopped"
          && typeof onBeforeJobClose === "function"
        ) {
          onBeforeJobClose(tables);
        }
        const matched = rows.filter((row) => matches(row, state.filters));
        for (const row of matched) Object.assign(row, state.payload);
        return { data: matched.map((row) => ({ ...row })), error: null };
      }
      const matched = rows.filter((row) => matches(row, state.filters));
      return { data: matched.map((row) => ({ ...row })), error: null };
    };
    const builder = {
      select: () => builder,
      update(payload) {
        state.op = "update";
        state.payload = payload;
        return builder;
      },
      eq(column, value) {
        state.filters.push({ op: "eq", column, value });
        return builder;
      },
      in(column, value) {
        state.filters.push({ op: "in", column, value });
        return builder;
      },
      limit: () => builder,
      maybeSingle() {
        const result = execute();
        return Promise.resolve({ data: result.data[0] || null, error: null });
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(execute()).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  function rpc(name, params) {
    rpcCalls.push({ name, params });
    return Promise.resolve({ data: 2, error: null });
  }

  return { from, rpc, tables, rpcCalls };
}

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const STALE_ISO = new Date(NOW - HEARTBEAT_STALE_MS - 30_000).toISOString();
const FRESH_ISO = new Date(NOW - 30_000).toISOString();

test("isJobHeartbeatStale uses heartbeat_at and falls back to started_at", () => {
  assert.equal(isJobHeartbeatStale({ heartbeat_at: STALE_ISO }, NOW), true);
  assert.equal(isJobHeartbeatStale({ heartbeat_at: FRESH_ISO }, NOW), false);
  assert.equal(isJobHeartbeatStale({ heartbeat_at: null, started_at: STALE_ISO }, NOW), true);
  assert.equal(isJobHeartbeatStale({ heartbeat_at: null, started_at: FRESH_ISO }, NOW), false);
  assert.equal(isJobHeartbeatStale({}, NOW), false);
});

test("stopScan closes stale running job and finalises parent when shared worker is stale", async () => {
  const supabase = createFakeSupabase({
    scans: [{ id: "scan-1", status: "running", stop_requested_at: null }],
    storeScans: [{ id: "ss-1", scan_id: "scan-1", store_id: "s1", status: "running" }],
    jobs: [
      {
        id: "j-1",
        scan_id: "scan-1",
        store_id: "s1",
        status: "running",
        cancel_requested: false,
        started_at: STALE_ISO,
        heartbeat_at: STALE_ISO,
      },
    ],
    settings: [
      {
        key: "__system_worker_heartbeat",
        updated_at: STALE_ISO,
        value: { timestamp: Math.floor((NOW - HEARTBEAT_STALE_MS - 30_000) / 1000) },
      },
    ],
  });

  const result = await stopScan({ supabase, scanId: "scan-1", userId: "u1", now: NOW });
  assert.equal(result.status, "stopped");
  assert.equal(supabase.tables.product_intel_scan_jobs[0].status, "stopped");
  assert.equal(supabase.tables.product_intel_scan_jobs[0].error_class, "stopped");
  assert.equal(supabase.tables.product_intel_store_scans[0].status, "partial");
  assert.equal(supabase.tables.product_intel_store_scans[0].error_class, "stopped");
  assert.equal(
    supabase.tables.product_intel_store_scans[0].note,
    "Stopped by user; the worker went offline",
  );
  assert.equal(supabase.tables.product_intel_scans[0].status, "stopped");
  assert.equal(supabase.tables.product_intel_data_epoch[0].epoch, 2);
  assert.equal(supabase.tables.product_intel_data_epoch[0].reason, "scan_stop");
});

test("stopScan closes stale running job when shared worker heartbeat is missing", async () => {
  const supabase = createFakeSupabase({
    scans: [{ id: "scan-1", status: "running", stop_requested_at: null }],
    storeScans: [{ id: "ss-1", scan_id: "scan-1", store_id: "s1", status: "running" }],
    jobs: [
      {
        id: "j-1",
        scan_id: "scan-1",
        store_id: "s1",
        status: "running",
        cancel_requested: false,
        started_at: STALE_ISO,
        heartbeat_at: null,
      },
    ],
    settings: [],
  });

  const result = await stopScan({ supabase, scanId: "scan-1", userId: "u1", now: NOW });
  assert.equal(result.status, "stopped");
  assert.equal(supabase.tables.product_intel_scan_jobs[0].status, "stopped");
  assert.equal(supabase.tables.product_intel_store_scans[0].status, "partial");
});

test("stopScan sets flags only when shared worker is alive", async () => {
  const supabase = createFakeSupabase({
    scans: [{ id: "scan-1", status: "running", stop_requested_at: null }],
    storeScans: [{ id: "ss-1", scan_id: "scan-1", store_id: "s1", status: "running" }],
    jobs: [
      {
        id: "j-1",
        scan_id: "scan-1",
        store_id: "s1",
        status: "running",
        cancel_requested: false,
        started_at: STALE_ISO,
        heartbeat_at: STALE_ISO,
      },
    ],
    settings: [
      {
        key: "__system_worker_heartbeat",
        updated_at: FRESH_ISO,
        value: { timestamp: Math.floor((NOW - 30_000) / 1000) },
      },
    ],
  });

  const result = await stopScan({ supabase, scanId: "scan-1", userId: "u1", now: NOW });
  assert.equal(result.status, "running");
  assert.ok(result.stop_requested_at);
  assert.equal(supabase.tables.product_intel_scan_jobs[0].status, "running");
  assert.equal(supabase.tables.product_intel_scan_jobs[0].cancel_requested, true);
  assert.equal(supabase.tables.product_intel_store_scans[0].status, "running");
});

test("stopScan sets flags only when worker is dead but job heartbeat is still fresh", async () => {
  const supabase = createFakeSupabase({
    scans: [{ id: "scan-1", status: "running", stop_requested_at: null }],
    storeScans: [{ id: "ss-1", scan_id: "scan-1", store_id: "s1", status: "running" }],
    jobs: [
      {
        id: "j-1",
        scan_id: "scan-1",
        store_id: "s1",
        status: "running",
        cancel_requested: false,
        started_at: FRESH_ISO,
        heartbeat_at: FRESH_ISO,
      },
    ],
    settings: [],
  });

  const result = await stopScan({ supabase, scanId: "scan-1", userId: "u1", now: NOW });
  assert.equal(result.status, "running");
  assert.ok(result.stop_requested_at);
  assert.equal(supabase.tables.product_intel_scan_jobs[0].status, "running");
  assert.equal(supabase.tables.product_intel_scan_jobs[0].cancel_requested, true);
  assert.equal(supabase.tables.product_intel_store_scans[0].status, "running");
});

test("stopScan does not overwrite a job finished concurrently by a live worker", async () => {
  const supabase = createFakeSupabase({
    scans: [{ id: "scan-1", status: "running", stop_requested_at: null }],
    storeScans: [{ id: "ss-1", scan_id: "scan-1", store_id: "s1", status: "running" }],
    jobs: [
      {
        id: "j-1",
        scan_id: "scan-1",
        store_id: "s1",
        status: "running",
        cancel_requested: false,
        started_at: STALE_ISO,
        heartbeat_at: STALE_ISO,
      },
    ],
    settings: [],
    onBeforeJobClose(tables) {
      tables.product_intel_scan_jobs[0].status = "complete";
      tables.product_intel_store_scans[0].status = "complete";
    },
  });

  const result = await stopScan({ supabase, scanId: "scan-1", userId: "u1", now: NOW });
  assert.equal(supabase.tables.product_intel_scan_jobs[0].status, "complete");
  assert.equal(supabase.tables.product_intel_store_scans[0].status, "complete");
  assert.equal(result.status, "complete");
});
