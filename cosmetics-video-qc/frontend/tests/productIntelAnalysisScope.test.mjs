import test from "node:test";
import assert from "node:assert/strict";
import { inAnalysis, restrictToAnalysisStores } from "../src/lib/productIntel/data.js";

const stores = [
  { id: "own", is_own: true, is_enabled: true },
  { id: "a", is_enabled: true, counts_in_analysis: true },
  { id: "ref", is_enabled: true, counts_in_analysis: false },
  { id: "off", is_enabled: false, counts_in_analysis: true },
  { id: "old", is_enabled: true }, // before migration 072: no column, counts
];

test("our store and switched-on direct stores count; reference and switched-off stores do not", () => {
  assert.deepEqual(stores.filter(inAnalysis).map((s) => s.id), ["own", "a", "old"]);
});

test("rows of excluded stores leave every list, the others are untouched", () => {
  const rows = (n) => ["own", "a", "ref", "off", "old"].map((id) => ({ id: `${n}-${id}`, store_id: id }));
  const out = restrictToAnalysisStores({ stores, matches: rows("m"), offers: rows("o"), events: rows("e"), other: [1, 2] });
  for (const key of ["matches", "offers", "events"]) {
    assert.deepEqual(out[key].map((r) => r.store_id), ["own", "a", "old"]);
  }
  assert.deepEqual(out.other, [1, 2]);
  assert.equal(out.stores.length, 3);
  assert.equal(out.storeScans, undefined);
});

test("a result with all stores on is returned whole", () => {
  const all = [{ id: "own", is_own: true }, { id: "a" }];
  const out = restrictToAnalysisStores({ stores: all, offers: [{ store_id: "own" }, { store_id: "a" }] });
  assert.equal(out.offers.length, 2);
});
