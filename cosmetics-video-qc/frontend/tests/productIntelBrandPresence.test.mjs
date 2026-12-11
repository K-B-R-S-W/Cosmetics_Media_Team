import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  brandGroupRows,
  filterBrandRows,
  hasCompetitorPresence,
  sortBrandRows,
} from "../src/lib/productIntel/filters.js";
import {
  BRAND_RULE_VERSION,
  SNAPSHOT_SCHEMA_VERSION,
  computeBrandPayload,
  isCurrentBrandRule,
  isCurrentSchema,
} from "../src/lib/productIntel/snapshots.js";

/**
 * CHECKPOINT 15 A1/A2 — the two things that let "Cosmetics.lk" rows survive, and
 * the default view that now keeps them and the empty brands out of the way.
 */

function brand(overrides = {}) {
  // `competitor_stores_carrying` is only defaulted when the caller did NOT mention
  // it, so a fixture can deliberately omit it to model a payload written before the
  // field existed.
  const competitor =
    "competitor_stores_carrying" in overrides ? overrides.competitor_stores_carrying : 0;
  return {
    brand_key: overrides.brand_key || "cerave",
    label: overrides.label || "CeraVe",
    carried: overrides.carried ?? true,
    stores_carrying: overrides.stores_carrying ?? 0,
    competitor_stores_carrying: competitor,
    total_products: overrides.total_products ?? 0,
    cells: overrides.cells || {},
  };
}

// --- A1: the stale-payload guard -------------------------------------------

test("a payload built by an older brand rule is NOT current, so it is recomputed", () => {
  // This is the exact defect: the stored payload was structurally valid
  // (schema_version 2) but held rows the current rule would drop.
  const stale = { schema_version: SNAPSHOT_SCHEMA_VERSION, rows: [] };
  assert.equal(isCurrentBrandRule(stale), false, "no brand_rule_version means it predates the rule");

  const oldRule = { brand_rule_version: BRAND_RULE_VERSION - 1 };
  assert.equal(isCurrentBrandRule(oldRule), false);

  assert.equal(isCurrentBrandRule({ brand_rule_version: BRAND_RULE_VERSION }), true);
});

test("the schema version was bumped past the stale payload's version", () => {
  // The stored payload that served 855 rows had schema_version 2, and the one that
  // served the image-less rows had 3. If this assertion ever fails because someone
  // lowered the number, a stale table can come back.
  assert.equal(SNAPSHOT_SCHEMA_VERSION, 5);
  assert.equal(isCurrentSchema({ schema_version: 2 }), false);
  assert.equal(isCurrentSchema({ schema_version: 3 }), false);
  assert.equal(isCurrentSchema({ schema_version: 4 }), false);
  assert.equal(isCurrentSchema({ schema_version: SNAPSHOT_SCHEMA_VERSION }), true);
});

test("computeBrandPayload stamps the rule version and carries the exclusions", () => {
  const rows = [brand()];
  rows.store_brand_exclusions = { keys: ["dryness"], labels: ["Cosmetics.lk"], products: 4, by_key: [] };
  const payload = computeBrandPayload({ rows, stores: [], priorityBrands: [] });
  assert.equal(payload.brand_rule_version, BRAND_RULE_VERSION);
  assert.deepEqual(payload.store_brand_exclusions.labels, ["Cosmetics.lk"]);
  assert.equal(payload.store_brand_exclusions.products, 4);
});

test("the route checks the brand rule on BOTH paths, so neither can serve a stale table", () => {
  // A structural test: the defect was one path honouring the guard and another not.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = fs.readFileSync(
    path.resolve(here, "..", "src", "app", "api", "product-intel", "brands", "route.js"),
    "utf-8",
  );
  assert.match(source, /isCurrentBrandRule\(existing\.payload\)/);
  // One shaping call, not two divergent branches: the old "plain first page" branch
  // returned the payload verbatim and is gone.
  assert.equal(
    /isPlainFirstPage/.test(source),
    false,
    "the plain-page bypass must not exist; it served stale rows and skipped every parameter",
  );
  assert.match(source, /buildBrandResponse\(/);
});

// --- A2: the default view --------------------------------------------------

test("the default group is every brand with COMPETITOR presence", () => {
  const rows = [
    brand({ brand_key: "a", competitor_stores_carrying: 3 }),
    brand({ brand_key: "b", competitor_stores_carrying: 0, carried: true }),
    brand({ brand_key: "c", competitor_stores_carrying: 1 }),
    brand({ brand_key: "d", competitor_stores_carrying: 0, carried: false }),
  ];
  const grouped = brandGroupRows(rows, "competitor");
  assert.deepEqual(grouped.map((row) => row.brand_key), ["a", "c"]);
  assert.deepEqual(
    brandGroupRows(rows, "none").map((row) => row.brand_key),
    ["b", "d"],
  );
  assert.equal(brandGroupRows(rows, "all").length, 4);
});

test("a brand WE carry but no competitor does is not in the default view", () => {
  // This is the case the old view got wrong: it sorted our own brands to the top,
  // which is how four "Cosmetics.lk" rows with 0 offers and 0 stores dominated.
  const ours = brand({
    brand_key: "dryness",
    label: "Cosmetics.lk",
    carried: true,
    stores_carrying: 1,
    competitor_stores_carrying: 0,
  });
  assert.equal(hasCompetitorPresence(ours), false);
  assert.equal(brandGroupRows([ours], "competitor").length, 0);
});

test("competitor presence falls back to the cells when the field is missing", () => {
  // An older payload has no competitor_stores_carrying. It must still be judged
  // correctly rather than defaulting to "no presence" and hiding real brands.
  const legacy = brand({
    competitor_stores_carrying: undefined,
    cells: {
      ours: { state: "products_found", count: 5 },
      s1: { state: "products_found", count: 9 },
    },
  });
  assert.equal(hasCompetitorPresence(legacy, { ownStoreId: "ours" }), true);

  // With our store identified, a brand only WE list has no competitor presence.
  const oursOnly = brand({
    competitor_stores_carrying: undefined,
    cells: { ours: { state: "products_found", count: 5 }, s1: { state: "not_detected" } },
  });
  assert.equal(hasCompetitorPresence(oursOnly, { ownStoreId: "ours" }), false);

  // Without the id the fallback stays conservative: any presence counts, so a real
  // brand can never be hidden by a missing field.
  assert.equal(hasCompetitorPresence(oursOnly), true);
});

test("the default ordering is competitor reach, then offers, then name", () => {
  const rows = [
    brand({ brand_key: "small", competitor_stores_carrying: 1, total_products: 5 }),
    brand({ brand_key: "wide", competitor_stores_carrying: 12, total_products: 10 }),
    brand({ brand_key: "mid", competitor_stores_carrying: 5, total_products: 2 }),
    brand({ brand_key: "wide2", competitor_stores_carrying: 12, total_products: 400, label: "Anua" }),
  ];
  const sorted = filterBrandRows(rows, { group: "competitor", q: "", carried: "all", store: "", state: "" });
  assert.deepEqual(
    sorted.map((row) => row.brand_key),
    ["wide2", "wide", "mid", "small"],
    "12 stores first, and within 12 stores the one with more offers",
  );
});

test("an explicit column sort overrides the default, in both directions", () => {
  const rows = [
    brand({ brand_key: "a", label: "Alpha", stores_carrying: 3, total_products: 30 }),
    brand({ brand_key: "b", label: "Beta", stores_carrying: 9, total_products: 10 }),
    brand({ brand_key: "c", label: "Charlie", stores_carrying: 1, total_products: 90 }),
  ];
  const byStoresDesc = sortBrandRows(rows, "stores", "desc");
  assert.deepEqual(byStoresDesc.map((r) => r.brand_key), ["b", "a", "c"]);
  const byStoresAsc = sortBrandRows(rows, "stores", "asc");
  assert.deepEqual(byStoresAsc.map((r) => r.brand_key), ["c", "a", "b"]);
  const byBrand = sortBrandRows(rows, "brand", "asc");
  assert.deepEqual(byBrand.map((r) => r.brand_key), ["a", "b", "c"]);
});

test("sorting by a store column uses in-stock then total, and unlisted sorts last", () => {
  const rows = [
    brand({ brand_key: "none", label: "None", cells: { s1: { state: "not_detected" } } }),
    brand({ brand_key: "half", label: "Half", cells: { s1: { state: "products_found", available_count: 1, count: 4 } } }),
    brand({ brand_key: "all", label: "All", cells: { s1: { state: "products_found", available_count: 5, count: 5 } } }),
  ];
  const sorted = sortBrandRows(rows, "cell:s1", "desc");
  assert.deepEqual(sorted.map((r) => r.brand_key), ["all", "half", "none"]);
});

test("the user's own filters still apply inside the group", () => {
  const rows = [
    brand({ brand_key: "a", competitor_stores_carrying: 3, carried: true }),
    brand({ brand_key: "b", competitor_stores_carrying: 2, carried: false }),
  ];
  const carriedOnly = filterBrandRows(rows, {
    group: "competitor",
    carried: "yes",
    q: "",
    store: "",
    state: "",
  });
  assert.deepEqual(carriedOnly.map((r) => r.brand_key), ["a"]);
});
