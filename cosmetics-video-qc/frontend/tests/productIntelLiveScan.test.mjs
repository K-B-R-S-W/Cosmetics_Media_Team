import test from "node:test";
import assert from "node:assert/strict";

import {
  fallbackScanIdFromStores,
  headerState,
  liveScanFromScans,
  liveScanIdFrom,
} from "../src/lib/productIntel/liveScan.js";
import { finaliseScan } from "../src/lib/productIntel/scanQueue.js";

/**
 * PART B: Stop for a queued scan that a newer Partial row was hiding.
 *
 * The popup used to read only each store's `latest` store-scan row. `latest` is
 * the NEWEST row, so an older queued parent scan was invisible and Stop never
 * rendered. These tests pin the parent-first selection and the stuck-parent
 * finalise that makes Stop close it.
 */

// ---------------------------------------------------------------- selection ---

test("an older queued scan is found even when a newer partial row hides it", () => {
  // What product_intel_scans holds: the newer scan finished Partial, the older
  // one is still queued (the reported production state).
  const scans = [
    { id: "scan-new", status: "partial", created_at: "2026-11-30T10:00:00Z" },
    { id: "scan-live", status: "queued", created_at: "2026-11-29T10:00:00Z" },
  ];
  assert.equal(liveScanIdFrom(scans), "scan-live");

  // The per-store view cannot see it: the store's latest row belongs to the
  // newer Partial scan, so the fallback really does return nothing here.
  const stores = [
    { id: "s1", latest: { id: "ss-new", scan_id: "scan-new", status: "partial" } },
  ];
  assert.equal(fallbackScanIdFromStores(stores), null);
});

test("a running parent is live too", () => {
  assert.equal(liveScanIdFrom([{ id: "scan-run", status: "running" }]), "scan-run");
});

test("no live parent returns null and the caller falls back to the store lookup", () => {
  const scans = [
    { id: "scan-a", status: "complete" },
    { id: "scan-b", status: "partial" },
  ];
  assert.equal(liveScanIdFrom(scans), null);
  assert.equal(liveScanFromScans(scans), null);

  const stores = [
    { id: "s1", latest: { id: "ss-a", scan_id: "scan-a", status: "complete" } },
    { id: "s2", latest: { id: "ss-b", scan_id: "scan-b", status: "running" } },
  ];
  assert.equal(fallbackScanIdFromStores(stores), "scan-b");
});

test("the fallback uses the parent scan_id, never the store row's own id", () => {
  const stores = [{ id: "s1", latest: { id: "store-row-1", scan_id: "parent-1", status: "queued" } }];
  assert.equal(fallbackScanIdFromStores(stores), "parent-1");
  // An old payload without scan_id keeps working through its own id.
  assert.equal(
    fallbackScanIdFromStores([{ id: "s1", latest: { id: "store-row-1", status: "queued" } }]),
    "store-row-1",
  );
});

test("a stuck parent with no queued or running store rows is still live", () => {
  const stuck = {
    id: "scan-stuck",
    status: "queued",
    stores: [
      { store_id: "s1", status: "partial" },
      { store_id: "s2", status: "complete" },
    ],
  };
  assert.equal(liveScanIdFrom([stuck]), "scan-stuck");
  // Nothing live at the store level, which is exactly why the parent wins.
  assert.equal(fallbackScanIdFromStores([{ id: "s1", latest: { status: "partial" } }]), null);
});

// -------------------------------------------------------------- finalisation ---

function fakeSupabase({ scan, storeRows = [] }) {
  const calls = [];
  function from(table) {
    const query = { table, op: "select", payload: null };
    const builder = {
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      update(payload) {
        query.op = "update";
        query.payload = payload;
        return builder;
      },
      maybeSingle: () =>
        Promise.resolve({
          data: table === "product_intel_scans" ? scan : null,
          error: null,
        }),
      then(onFulfilled, onRejected) {
        let result;
        if (query.op === "update") {
          calls.push({ table, op: "update", payload: query.payload });
          result = { data: [{ ...scan, ...query.payload }], error: null };
        } else if (table === "product_intel_store_scans") {
          result = { data: storeRows, error: null };
        } else {
          result = { data: [], error: null };
        }
        return Promise.resolve(result).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }
  return { from, calls };
}

const queuedScan = (overrides = {}) => ({
  id: "scan-live",
  status: "queued",
  stop_requested_at: null,
  ...overrides,
});

test("a stop closes a stuck parent that has no store rows at all", async () => {
  const supabase = fakeSupabase({
    scan: queuedScan({ stop_requested_at: "2026-11-30T12:00:00Z" }),
    storeRows: [],
  });
  const result = await finaliseScan(supabase, "scan-live");
  assert.equal(result.status, "stopped");
  assert.equal(supabase.calls.length, 1);
  assert.equal(supabase.calls[0].payload.status, "stopped");
});

test("an empty scan WITHOUT a stop request is left alone", async () => {
  const supabase = fakeSupabase({ scan: queuedScan(), storeRows: [] });
  const result = await finaliseScan(supabase, "scan-live");
  assert.equal(result.status, "queued");
  assert.equal(supabase.calls.length, 0);
});

test("a stop closes a parent whose store rows are all terminal", async () => {
  const supabase = fakeSupabase({
    scan: queuedScan({ stop_requested_at: "2026-11-30T12:00:00Z" }),
    storeRows: [{ status: "partial" }, { status: "complete" }],
  });
  const result = await finaliseScan(supabase, "scan-live");
  assert.equal(result.status, "stopped");
  assert.equal(supabase.calls.length, 1);
});

test("a live store row keeps the parent open", async () => {
  const supabase = fakeSupabase({
    scan: queuedScan({ stop_requested_at: "2026-11-30T12:00:00Z" }),
    storeRows: [{ status: "partial" }, { status: "queued" }],
  });
  const result = await finaliseScan(supabase, "scan-live");
  assert.equal(result.status, "queued");
  assert.equal(supabase.calls.length, 0);
});

test("the existing terminal outcomes are unchanged", async () => {
  const complete = fakeSupabase({
    scan: queuedScan({ stop_requested_at: "2026-11-30T12:00:00Z" }),
    storeRows: [{ status: "complete" }, { status: "complete" }],
  });
  assert.equal((await finaliseScan(complete, "scan-live")).status, "complete");

  const failed = fakeSupabase({
    scan: queuedScan(),
    storeRows: [{ status: "failed" }, { status: "blocked" }],
  });
  assert.equal((await finaliseScan(failed, "scan-live")).status, "failed");

  const partial = fakeSupabase({
    scan: queuedScan(),
    storeRows: [{ status: "partial" }],
  });
  assert.equal((await finaliseScan(partial, "scan-live")).status, "partial");
});

test("headerState returns stopping when a live scan has stop_requested_at", () => {
  assert.equal(
    headerState({
      scan: { id: "scan-1", status: "running", stop_requested_at: "2026-12-04T10:00:00Z" },
      trackedId: "scan-1",
      attention: 0,
    }),
    "stopping",
  );
  assert.equal(
    headerState({
      scan: { id: "scan-1", status: "running", stop_requested_at: null },
      trackedId: "scan-1",
      attention: 0,
    }),
    "scanning",
  );
});
