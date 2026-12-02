import test from "node:test";
import assert from "node:assert/strict";

import {
  buildScanPlan,
  estimateStore,
  estimateTrackedStore,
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

test("a Shopify estimate is thirty seconds per page", () => {
  const shopify = { domain: "cosmetics.lk", extraction_route: "shopify_feed_country_lk" };
  assert.equal(estimateStore(shopify, { pages_read: 5, records_read: 1239 }).duration_sec, 150);
  assert.equal(estimateStore(shopify, { pages_read: 5, records_read: 1239 }).pages_expected, 5);
  assert.equal(estimateStore(shopify, { pages_read: 16, records_read: 4072 }).duration_sec, 480);
  // No complete scan yet: the known catalogue size gives five pages.
  assert.equal(estimateStore(shopify, null).duration_sec, 150);
  assert.equal(estimateStore(shopify, null).duration_source, "shopify_feed_30s_page");
  assert.equal(estimateStore(shopify, { pages_read: 16, records_read: 4072 }).long_scan, false);
  // A blocked run's three read pages must not become a 90 s estimate.
  assert.equal(
    estimateStore(shopify, { status: "blocked", pages_read: 3, records_read: 796 }).duration_sec,
    150,
  );
});

test("a resumed Shopify estimate counts only the remaining pages", () => {
  const shopify = { domain: "cosmetics.lk", extraction_route: "shopify_feed_country_lk" };
  const complete = { status: "complete", pages_read: 6, records_read: 1400 };
  // Full catalogue: six pages, 30 s each.
  assert.equal(estimateStore(shopify, complete).duration_sec, 180);
  // Resuming at page 4 leaves pages 4, 5, 6 — three pages, not six.
  const resumed = estimateStore(shopify, complete, { next_page: 4 });
  assert.equal(resumed.duration_sec, 90);
  assert.equal(resumed.pages_remaining, 3);
  assert.equal(resumed.resume_from, 4);
  assert.equal(resumed.pages_expected, 6);
  // A cursor on page 1 is the same as no cursor at all.
  assert.equal(estimateStore(shopify, complete, { next_page: 1 }).duration_sec, 180);
  assert.equal(estimateStore(shopify, complete, { next_page: 1 }).resume_from, null);
});

test("buildScanPlan selects all stores by default and carries scope/deadlines", () => {
  const plan = buildScanPlan(stores, {}, { mode: "full_catalogue", scope: "brand_scoped", selectedIds: [] });
  assert.equal(plan.length, 2);
  assert.equal(plan.every((item) => item.selected), true);
  assert.equal(plan[0].scope, "full_catalogue");
  assert.equal(plan[1].scope, "brand_scoped");
  assert.equal(plan[0].cost_usd, 0);
});

test("a tracked refresh estimate comes from the measured tracked runs, not a full scan", () => {
  const tracked = estimateTrackedStore({ domain: "watsans.lk", tracked_urls: 21 });
  // 77 s + 21 × 1.6 s = 110.6 s, the measured 111 s run.
  assert.equal(tracked.duration_sec, 111);
  assert.equal(tracked.duration_source, "tracked_model");
  assert.equal(tracked.urls, 21);

  const more = estimateTrackedStore({ domain: "watsans.lk", tracked_urls: 246 });
  // The second measurement is 472 s; the model gives 471 s.
  assert.ok(Math.abs(more.duration_sec - 472) <= 1);

  const measured = estimateTrackedStore({
    domain: "watsans.lk",
    tracked_urls: 21,
    latest: { scope: "tracked", duration_sec: 132 },
  });
  assert.equal(measured.duration_sec, 132);
  assert.equal(measured.duration_source, "last_tracked_scan");

  // A full-scan duration must never be used for a tracked estimate.
  const fullOnly = estimateTrackedStore({
    domain: "watsans.lk",
    tracked_urls: 21,
    latest: { scope: "full_catalogue", duration_sec: 4769 },
  });
  assert.equal(fullOnly.duration_sec, 111);

  assert.equal(estimateTrackedStore({ domain: "watsans.lk", tracked_urls: 0 }).duration_sec, 0);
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
