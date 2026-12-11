import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { buildPriceRows, buildReviewQueue } from "../src/lib/productIntel/data.js";
import { filterPriceRows } from "../src/lib/productIntel/filters.js";
import { suspectCodes } from "../src/lib/productIntel/flags.js";
import { fromCompactPayload, toCompactPayload } from "../src/lib/productIntel/priceRows.js";
import { loadReviewMatch } from "../src/lib/productIntel/server.js";

// The same file backend/tests/test_product_intel_flag_fixtures.py runs.
const CASES = JSON.parse(
  fs.readFileSync(new URL("../../backend/tests/fixtures/suspect_flags.json", import.meta.url), "utf8"),
);

for (const item of CASES) {
  test(`shared flag case: ${item.name}`, () => {
    assert.deepEqual(suspectCodes(item.ours, item.theirs), item.codes);
  });
}

// ------------------------------------------------------- on the saved matches ----

const freeze = (value) => {
  Object.values(value || {}).forEach((item) => item && typeof item === "object" && freeze(item));
  return Object.freeze(value);
};

const offer = (id, store, title, price) => ({
  id, store_id: store, title, effective_price_lkr: price, price_lkr: price,
  currency: "LKR", stock_state: "in_stock", observed_at: new Date().toISOString(),
});

function fixture() {
  const match = (id, store, offerId, variant = "v1") => ({
    id, own_variant_id: variant, store_id: store, offer_id: offerId,
    state: "accepted", confidence: "confirmed", evidence: { edition: { relation: "same" } },
  });
  return freeze({
    ownProducts: [{ id: "p1", title: "COSRX Snail Essence 96ml" }, { id: "p2", title: "Nivea Cream 100ml" }],
    ownVariants: [
      { id: "v1", own_product_id: "p1", title: "COSRX Snail Essence 96ml", effective_price_lkr: 5000 },
      { id: "v2", own_product_id: "p2", title: "Nivea Cream 100ml", effective_price_lkr: 900 },
    ],
    offers: [
      offer("o1", "s1", "COSRX Snail Essence 96ml Twin Pack", 4000),
      offer("o2", "s2", "COSRX Snail Essence 96ml", 4800),
      offer("o3", "s1", "Nivea Cream 100ml", 950),
    ],
    matches: [match("m1", "s1", "o1"), match("m2", "s2", "o2"), match("m3", "s1", "o3", "v2")],
    stores: [{ id: "s1", domain: "a.lk" }, { id: "s2", domain: "b.lk" }],
  });
}

test("a flagged match keeps its price and is counted on its product", () => {
  const data = fixture();
  const rows = buildPriceRows(data);
  const [first, clean] = ["p1", "p2"].map((id) => rows.find((row) => row.id === id));
  assert.equal(first.suspect_matches, 1);
  assert.equal(first.cheapest.price_lkr, 4000);
  assert.deepEqual(first.cheapest.flags, [{ code: "bundle", label: "Bundle vs single" }]);
  assert.equal(clean.suspect_matches, 0);
  assert.equal("flags" in clean.cheapest, false);
  const offers = first.variants[0].offers;
  assert.deepEqual(offers.map((item) => [item.match_id, item.flags.length]), [["m1", 1], ["m2", 0]]);
  assert.deepEqual(data.matches.map((item) => item.state), ["accepted", "accepted", "accepted"]);
});

test("suspect matches only keeps the flagged products, also after the compact round trip", () => {
  const rows = buildPriceRows(fixture());
  const compact = fromCompactPayload(toCompactPayload({ rows, stores: fixture().stores })).rows;
  for (const list of [rows, compact]) {
    const kept = filterPriceRows(list, { suspect: "1", minGap: null });
    assert.deepEqual(kept.map((row) => [row.id, row.suspect_matches]), [["p1", 1]]);
    assert.equal(filterPriceRows(list, { suspect: "", minGap: null }).length, 2);
  }
});

test("opening one match reads single rows and writes nothing", async () => {
  const data = fixture();
  const tables = {
    product_intel_matches: data.matches, product_intel_own_variants: data.ownVariants,
    product_intel_own_products: data.ownProducts, product_intel_offers: data.offers,
    product_intel_stores: data.stores,
  };
  const reads = [];
  const supabase = {
    from(name) {
      let rows = tables[name];
      const query = {
        select: () => query,
        order: () => query,
        limit: () => query,
        range: () => query,
        eq: (column, value) => ((rows = rows.filter((row) => row[column] === value)), query),
        then: (resolve, reject) => {
          reads.push(name);
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return query; // insert, update, upsert and delete do not exist: using one throws
    },
  };
  const id = "11111111-1111-4111-8111-111111111111";
  tables.product_intel_matches = [{ ...data.matches[0], id }];
  const [row] = buildReviewQueue({ ...(await loadReviewMatch(supabase, id)), anyState: true });
  assert.deepEqual([row.state, row.flags[0].code], ["accepted", "bundle"]);
  assert.equal(reads.length, 5);
  assert.deepEqual((await loadReviewMatch(supabase, "nonsense")).matches, []);
});
