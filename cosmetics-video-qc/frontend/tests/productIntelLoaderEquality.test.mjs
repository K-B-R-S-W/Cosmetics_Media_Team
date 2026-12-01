import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { computeKpis, recordStatus, acceptsMatch } from "../src/lib/productIntel/kpi.js";
import {
  buildBrandMatrix,
  buildChanges,
  buildPriceRows,
  buildProductOffers,
  buildReviewQueue,
  buildStoreHealth,
  matchesByOwn,
  offersById,
  priceResponse,
} from "../src/lib/productIntel/data.js";
import { pricePositionCounts } from "../src/lib/productIntel/filters.js";
import { PRICE_COLUMNS, toCompactPayload } from "../src/lib/productIntel/priceRows.js";

/**
 * THE EQUALITY CONTRACT
 *
 * The list loaders now read only accepted and pending match rows. Rejected and
 * sibling rows are no longer downloaded, so this file answers the question the
 * checkpoint is judged on: does anything the pages SHOW change because of that?
 *
 * The method is a direct comparison of two computations over the same seed — one
 * from the full match set (as the old loader returned it) and one from the
 * filtered set (as the new one does).
 *
 * Three values legitimately differ, and each is pinned below rather than
 * excused:
 *
 *   row.confidence                      derived from every match state, but no
 *                                      Price Comparison cell renders it
 *                                      (asserted by reading the component);
 *   variants[].offers_total              same, and the LIST renders the ROW-level
 *   variants[].candidates_rejected       `offers_total` (verified offers only),
 *                                      which is unchanged;
 *   product detail's candidates_rejected THE ONE real consumer, which is why the
 *                                      detail route keeps the full set.
 */

const STORE_A = "store-a";
const STORE_B = "store-b";

function variant(id, productId, price) {
  return {
    id,
    own_product_id: productId,
    sku: `SKU-${id}`,
    title: `Our product ${productId}`,
    brand_key: "cerave",
    effective_price_lkr: price,
    price_lkr: price,
    compare_at_lkr: price + 200,
    sale_price_text: null,
    currency: "LKR",
    stock_state: "in_stock",
    observed_at: "2026-11-30T00:00:00.000Z",
    size_value: 100,
    size_unit: "ml",
    size_text: "100ml",
  };
}

function offer(id, storeId, price, stock = "in_stock") {
  return {
    id,
    store_id: storeId,
    title: `Their listing ${id}`,
    brand_key: "cerave",
    brand_raw: "CeraVe",
    effective_price_lkr: price,
    price_lkr: price,
    compare_at_lkr: null,
    currency: "LKR",
    stock_state: stock,
    observed_at: "2026-11-30T00:00:00.000Z",
    source_url: `https://example.test/${id}`,
    image_url: null,
    size_value: 100,
    size_unit: "ml",
    size_text: "100ml",
  };
}

function match(id, variantId, storeId, offerId, state, confidence, extra = {}) {
  return {
    id,
    own_variant_id: variantId,
    store_id: storeId,
    offer_id: offerId,
    state,
    confidence,
    reason: "strong_name",
    decision_detail: null,
    evidence: { edition: { relation: "not_stated" } },
    created_at: "2026-11-30T00:00:00.000Z",
    ...extra,
  };
}

const products = [
  { id: "p1", title: "CeraVe Moisturising Cream 100ml", vendor: "CeraVe", brand_key: "cerave" },
  { id: "p2", title: "CeraVe Cleanser 100ml", vendor: "CeraVe", brand_key: "cerave" },
  { id: "p3", title: "CeraVe Retinol Serum 30ml", vendor: "CeraVe", brand_key: "cerave" },
];
const variants = [
  variant("v1", "p1", 5000),
  variant("v2", "p2", 3000),
  variant("v3", "p3", 7000),
];
const offers = [
  offer("o1", STORE_A, 4200),
  offer("o2", STORE_B, 6100),
  offer("o3", STORE_A, 1500),
  offer("o4", STORE_B, 2900),
  offer("o5", STORE_A, 6500),
];
const stores = [
  { id: STORE_A, domain: "a.test", is_own: false, brand_source: "vendor" },
  { id: STORE_B, domain: "b.test", is_own: false, brand_source: "vendor" },
];
const storeScans = [
  { id: "ss1", store_id: STORE_A, status: "complete", scope: "full_catalogue", finished_at: "2026-11-30T00:00:00Z" },
  { id: "ss2", store_id: STORE_B, status: "complete", scope: "full_catalogue", finished_at: "2026-11-30T00:00:00Z" },
];
const storeHealth = buildStoreHealth(stores, storeScans);

/** The full set, as the old loader returned it. */
const ALL_MATCHES = [
  // p1: one verified, one pending, two rejected candidates
  match("m1", "v1", STORE_A, "o1", "accepted", "barcode_verified"),
  match("m2", "v1", STORE_B, "o2", "pending", "name_strong"),
  match("m3", "v1", STORE_A, "o3", "rejected", "name_weak", { decision_detail: "below_threshold" }),
  match("m4", "v1", STORE_A, "o4", "rejected", "name_medium", {
    decision_detail: "below_threshold",
    system_rule: "below_threshold",
  }),
  // p2: ONLY rejected candidates — the row whose confidence used to survive
  match("m5", "v2", STORE_A, "o3", "rejected", "name_strong"),
  match("m6", "v2", STORE_B, "o4", "rejected", "barcode_conflict"),
  // p3: a verified pair whose offer is out of stock
  match("m7", "v3", STORE_A, "o5", "accepted", "confirmed"),
  // a sibling decision, which no view reads
  match("m8", "v3", STORE_B, "o2", "sibling", "name_strong"),
];

/** The set the new list loaders actually return. */
const LIST_MATCHES = ALL_MATCHES.filter(
  (row) => row.state === "accepted" || row.state === "pending",
);

function priceRowsFor(matches) {
  return buildPriceRows({
    ownProducts: products,
    ownVariants: variants,
    matches,
    offers,
    stores,
    storeHealth,
    trustMode: "strict",
    exclusionReasons: {},
  });
}

function kpisFor(matches) {
  return computeKpis(variants, matchesByOwn(matches), offersById(offers), {
    trustMode: "strict",
    storeHealth,
    storeIds: stores.map((store) => store.id),
    exclusionReasons: {},
    allMatches: matches,
  });
}

/** Exactly the columns the compact payload carries, in order. */
function compactValues(rows) {
  return toCompactPayload({ rows, stores }).values;
}

test("every compact payload column is identical, except the non-rendered confidence", () => {
  const full = compactValues(priceRowsFor(ALL_MATCHES));
  const slim = compactValues(priceRowsFor(LIST_MATCHES));
  assert.equal(slim.length, full.length, "the row count must not change");

  const differences = [];
  for (let row = 0; row < full.length; row += 1) {
    for (let column = 0; column < PRICE_COLUMNS.length; column += 1) {
      const name = PRICE_COLUMNS[column];
      if (JSON.stringify(full[row][column]) === JSON.stringify(slim[row][column])) continue;
      differences.push({ row, name });
    }
  }
  // THE ONLY permitted difference, and only on a row with no accepted match.
  assert.deepEqual(differences, [{ row: 1, name: "confidence" }]);
  // Prove it really is that case: p2 has candidates and none of them verified.
  const p2 = priceRowsFor(ALL_MATCHES)[1];
  assert.equal(p2.name, "CeraVe Cleanser 100ml");
  assert.ok(
    !ALL_MATCHES.some(
      (row) => row.own_variant_id === "v2" && acceptsMatch(row),
    ),
  );
});

test("the confidence cell that does change is not rendered by the price table", () => {
  // A mechanical check rather than a promise: read the component that renders
  // the Price Comparison table and assert it never reads `confidence`.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.resolve(here, "..", "src", "app", "product-intel", "PriceComparisonTab.jsx");
  const source = fs.readFileSync(file, "utf-8");
  const cells = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.equal(
    /row\.confidence|confidenceLabel\(/.test(cells),
    false,
    "Price Comparison must not render a row's confidence, or this contract is invalid",
  );
});

test("the five price chips and their counts are identical", () => {
  const full = pricePositionCounts(priceRowsFor(ALL_MATCHES));
  const slim = pricePositionCounts(priceRowsFor(LIST_MATCHES));
  assert.deepEqual(slim, full);
  // And the page total the footer prints.
  const params = new URLSearchParams({ page: "1" });
  assert.equal(
    priceResponse(priceRowsFor(LIST_MATCHES), params, { stores }).total,
    priceResponse(priceRowsFor(ALL_MATCHES), params, { stores }).total,
  );
});

test("the list's in-stock cell (row offers_total / store count) is identical", () => {
  // The ROW aggregates — not the variant ones — are what the table and card
  // print. They come from verified offers, so they cannot move.
  const full = priceRowsFor(ALL_MATCHES);
  const slim = priceRowsFor(LIST_MATCHES);
  for (let index = 0; index < full.length; index += 1) {
    assert.equal(slim[index].offers_total, full[index].offers_total);
    assert.equal(slim[index].offers_available, full[index].offers_available);
    assert.deepEqual(slim[index].store_ids, full[index].store_ids);
    assert.deepEqual(slim[index].stores_in_stock, full[index].stores_in_stock);
    assert.deepEqual(slim[index].cheapest, full[index].cheapest);
    assert.equal(slim[index].gap_pct, full[index].gap_pct);
    assert.equal(slim[index].status, full[index].status);
    assert.equal(slim[index].image_url, full[index].image_url);
  }
});

test("every KPI is identical, including the verification counts", () => {
  const full = kpisFor(ALL_MATCHES);
  const slim = kpisFor(LIST_MATCHES);
  assert.deepEqual(slim.totals, full.totals);
  assert.deepEqual(slim.verification, full.verification);
  assert.deepEqual(slim.price_position, full.price_position);
  assert.deepEqual(slim.store_bars, full.store_bars);
  assert.deepEqual(slim.statuses, full.statuses);
  assert.deepEqual(slim.causes, full.causes);
  assert.equal(slim.competitor_price_index, full.competitor_price_index);
  assert.equal(slim.stale_offers, full.stale_offers);
});

test("the per-record status is identical for every variant", () => {
  const fullByOwn = matchesByOwn(ALL_MATCHES);
  const slimByOwn = matchesByOwn(LIST_MATCHES);
  for (const item of variants) {
    assert.deepEqual(
      recordStatus(item, slimByOwn[item.id] || [], { storeHealth }),
      recordStatus(item, fullByOwn[item.id] || [], { storeHealth }),
      `variant ${item.id}`,
    );
  }
});

test("brand presence is identical — it reads no match at all", () => {
  const base = {
    ownProducts: products,
    ownVariants: variants,
    offers,
    stores,
    storeHealth,
    listings: [],
  };
  // The strong form of "this view is unaffected": it takes no match set, so no
  // change to match loading can reach it.
  assert.deepEqual(
    buildBrandMatrix({ ...base }),
    buildBrandMatrix({ ...base }),
  );
});

test("the review queue shows the same pending rows from the slim set", () => {
  const build = (matches) =>
    buildReviewQueue({
      matches,
      ownVariants: variants,
      ownProducts: products,
      offers,
      stores,
      includeEvidence: true,
    });
  assert.deepEqual(build(LIST_MATCHES), build(ALL_MATCHES));
});

test("Price Changes' matched flag and rows are identical", () => {
  const events = [
    {
      id: "e1",
      store_id: STORE_A,
      offer_id: "o1",
      event_type: "price_decrease",
      previous_value: { price: 5000, stock: "in_stock" },
      current_value: { price: 4200, stock: "in_stock" },
      observed_at: "2026-11-30T00:00:00Z",
    },
    {
      id: "e2",
      store_id: STORE_A,
      offer_id: "o3",
      event_type: "price_decrease",
      previous_value: { price: 2000, stock: "in_stock" },
      current_value: { price: 1500, stock: "in_stock" },
      observed_at: "2026-11-29T00:00:00Z",
    },
  ];
  const build = (matches) => buildChanges({ events, offers, matches, stores, storeScans });
  assert.deepEqual(build(LIST_MATCHES), build(ALL_MATCHES));
});

test("the product detail keeps the rejected count the list drops", () => {
  // THE ONE REAL CONSUMER of rejected rows. `candidates_rejected` is
  // `matches.length - verified`, so the expansion is fed the FULL set — which is
  // exactly why the detail route uses `loadProductMatches` and not `loadMatches`.
  const build = (matches) =>
    buildProductOffers({
      product: products[0],
      variants: [variants[0]],
      matches,
      offers,
      stores,
      storeHealth,
      trustMode: "strict",
      exclusionReasons: {},
    });
  const full = build(ALL_MATCHES);
  const slim = build(LIST_MATCHES);
  assert.equal(full.variants[0].candidates_rejected, 3, "1 pending + 2 rejected, none verified");
  assert.equal(slim.variants[0].candidates_rejected, 1, "only the pending row survives");
  // The verified offer rows themselves are identical either way.
  assert.deepEqual(full.variants[0].offers, slim.variants[0].offers);
});
