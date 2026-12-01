import test from "node:test";
import assert from "node:assert/strict";

import { slowScanCopy, slowStoreInScan } from "../src/lib/productIntel/slowScan.js";

/**
 * CHECKPOINT 17 Step 4: the watsans.lk confirmation copy.
 *
 * Every start path funnels through the same request helper, so the property
 * that matters here is the copy: a full scan warns about 40+ minutes, and a
 * tracked refresh uses the measured tracked estimate instead.
 */

const stores = [
  { id: "s1", domain: "kikibeauty.lk", tracked_urls: 10 },
  { id: "s2", domain: "watsans.lk", tracked_urls: 21 },
];

test("watsans is found however the store set was built", () => {
  assert.equal(slowStoreInScan(stores, ["s1"]), null);
  assert.equal(slowStoreInScan(stores, []), null);
  assert.equal(slowStoreInScan(stores, [2]), null);
  assert.equal(slowStoreInScan(stores, ["s1", "s2"])?.id, "s2");
  assert.equal(slowStoreInScan(stores, ["s2"])?.domain, "watsans.lk");
});

test("a full or brand-scoped watsans scan warns about 40 minutes and the other stores", () => {
  const copy = slowScanCopy({ mode: "full_catalogue", store: stores[1] });
  assert.equal(copy.lines[0], "This store takes longer. Estimate: 40 minutes or more (a full scan can take over an hour).");
  assert.match(copy.lines[1], /Other stores in this scan run before or after it/);
  assert.match(copy.lines[2], /Closing this popup leaves the worker running/);
  assert.equal(copy.estimate_sec, null);
});

test("a tracked refresh uses the real tracked estimate, never the 40-minute claim", () => {
  const copy = slowScanCopy({ mode: "tracked", store: stores[1] });
  assert.doesNotMatch(copy.lines.join(" "), /40 minutes/);
  assert.match(copy.lines[0], /21 tracked URLs/);
  // 77 s + 21 × 1.6 s ≈ 111 s, the measured 21-URL run.
  assert.match(copy.lines[0], /about 2 minutes/);
  assert.equal(copy.estimate_sec, 111);
  assert.equal(copy.estimate_source, "tracked_model");
});

test("a tracked refresh prefers a real tracked scan duration", () => {
  const measured = {
    id: "s2",
    domain: "watsans.lk",
    tracked_urls: 21,
    latest: { scope: "tracked", duration_sec: 132 },
  };
  const copy = slowScanCopy({ mode: "tracked", store: measured });
  assert.equal(copy.estimate_sec, 132);
  assert.equal(copy.estimate_source, "last_tracked_scan");
  assert.match(copy.lines[0], /about 2 minutes/);
});

test("a tracked refresh with no verified URLs says so instead of inventing a duration", () => {
  const copy = slowScanCopy({ mode: "tracked", store: { id: "s2", domain: "watsans.lk", tracked_urls: 0 } });
  assert.equal(copy.estimate_sec, 0);
  assert.match(copy.lines[0], /no verified tracked URLs/);
  assert.doesNotMatch(copy.lines[0], /40 minutes/);
});

test("the confirmation is not a setting: the same copy is produced every time", () => {
  const first = slowScanCopy({ mode: "full_catalogue", store: stores[1] });
  const second = slowScanCopy({ mode: "full_catalogue", store: stores[1] });
  assert.deepEqual(first, second);
  assert.equal(first.confirm_label, "Continue");
  assert.equal(first.cancel_label, "Cancel");
});
