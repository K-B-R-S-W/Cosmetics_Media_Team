import test from "node:test";
import assert from "node:assert/strict";

import {
  buildScanPlan,
  estimateStore,
  progressPercent,
  scanIsActive,
  scanTotals,
  storeDeadlines,
  storeScopeFor,
  summariseScan,
  validateScanRequest,
} from "../src/lib/productIntel/scanPlan.js";

const stores = [
  {
    id: "s1",
    domain: "shop1.lk",
    is_enabled: true,
    brand_scope_available: false,
    is_own: false,
  },
  {
    id: "s2",
    domain: "watsans.lk",
    is_enabled: true,
    brand_scope_available: true,
    is_own: false,
  },
];

test("brand scope applies only to stores that support it", () => {
  assert.equal(storeScopeFor(stores[0], "brand_scoped"), "full_catalogue");
  assert.equal(storeScopeFor(stores[1], "brand_scoped"), "brand_scoped");
  assert.equal(storeScopeFor(stores[1], "tracked"), "tracked");
});

test("deadlines use the per-run watsans values and never the global worker setting", () => {
  assert.deepEqual(storeDeadlines(stores[1], "full_catalogue", "full_catalogue"), { soft: 5400, hard: 6000 });
  assert.deepEqual(storeDeadlines(stores[1], "full_catalogue", "brand_scoped"), { soft: 4200, hard: 4800 });
  assert.deepEqual(storeDeadlines(stores[0], "tracked", "tracked"), { soft: 2400, hard: 3000 });
});

test("estimates prefer the last local scan, then the first-run measurement", () => {
  assert.equal(estimateStore(stores[1], { duration_sec: 3000 }).duration_source, "last_scan");
  assert.equal(estimateStore(stores[1], null).duration_source, "first_run");
  assert.equal(estimateStore(stores[1], null).duration_sec, 4769);
  assert.equal(estimateStore(stores[1], null).max_records, 2786);
  assert.equal(estimateStore(stores[1], null).cost_usd, 0);
});

test("a store whose last full scan took over ten minutes is a long scan", () => {
  assert.equal(estimateStore(stores[1], null).long_scan, true);
  assert.equal(estimateStore(stores[0], null).long_scan, false);
  const plan = buildScanPlan(stores, {}, { mode: "full_catalogue", scope: "full_catalogue" });
  const watsans = plan.find((row) => row.store.domain === "watsans.lk");
  assert.equal(watsans.long_scan, true);
  assert.equal(watsans.duration_sec >= 600, true);
});

test("buildScanPlan selects all stores by default and carries scope/deadlines", () => {
  const plan = buildScanPlan(stores, {}, { mode: "full_catalogue", scope: "brand_scoped", selectedIds: [] });
  assert.equal(plan.length, 2);
  assert.equal(plan.every((item) => item.selected), true);
  assert.equal(plan[0].scope, "full_catalogue");
  assert.equal(plan[1].scope, "brand_scoped");
  assert.equal(plan[0].cost_usd, 0);
});

test("scan validation and progress summaries", () => {
  assert.equal(validateScanRequest({ storeIds: [], mode: "full_catalogue", scope: "full_catalogue" }), "Select at least one store.");
  assert.equal(validateScanRequest({ storeIds: ["s1"], mode: "bad", scope: "full_catalogue" }), "Choose a scan type.");
  assert.equal(validateScanRequest({ storeIds: ["s1"], mode: "full_catalogue", scope: "bad" }), "Choose a valid scope.");
  assert.equal(validateScanRequest({ storeIds: ["s1"], mode: "full_catalogue", scope: "full_catalogue" }), null);

  const rows = [
    { status: "complete" },
    { status: "partial" },
    { status: "failed" },
    { status: "running" },
  ];
  assert.deepEqual(scanTotals(rows).counts, { complete: 1, partial: 1, failed: 1, running: 1 });
  assert.equal(scanTotals(rows).total, 4);
  assert.equal(progressPercent(rows), 75);
  assert.equal(scanIsActive({ status: "running" }, rows), true);
  assert.equal(scanIsActive({ status: "complete" }, [{ status: "complete" }]), false);
  assert.equal(summariseScan({}, [{ status: "complete" }]).tone, "green");
  assert.equal(summariseScan({}, [{ status: "blocked" }, { status: "failed" }]).tone, "red");
});
