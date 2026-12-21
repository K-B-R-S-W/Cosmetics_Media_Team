import test from "node:test";
import assert from "node:assert/strict";

import {
  PRICE_COLUMNS,
  fromCompactPayload,
  toCompactPayload,
} from "../src/lib/productIntel/priceRows.js";

/**
 * CHECKPOINT 16 — the compact Price Comparison payload is POSITIONAL.
 *
 * `PRICE_COLUMNS` is the header list; every row is a bare value array whose index
 * must line up with it. There were no unit tests for this module at all, so a column
 * added in one place and not the other would silently shift every field after it.
 * These tests pin the contract, including the new `image_url` column.
 */

const STORES = [{ id: "s1", domain: "alpha.lk" }];

/** A row shaped exactly as `buildPriceRows` returns one. */
function row(overrides = {}) {
  return {
    id: "p1",
    name: "CeraVe Moisturising Cream 454g",
    brand_key: "cerave",
    brand: "CeraVe",
    sku: "CER-454",
    our_price: 1000,
    our_regular: 1200,
    our_sale: 1000,
    our_stock: "in_stock",
    status: "matched",
    offers_available: 1,
    offers_total: 1,
    cheapest: { store_id: "s1", store_domain: "alpha.lk", price_lkr: 800, offer_id: "o1" },
    difference_lkr: -200,
    gap_pct: -20,
    gap_lkr: -200,
    unit_price: { ours: 2.2, competitor: 1.76 },
    confidence: "confirmed",
    positions: ["competitor_cheaper"],
    store_ids: ["s1"],
    stock_states: ["in_stock"],
    editions: ["same"],
    max_cheaper_gap_pct: 20,
    size: { value: 454, unit: "g" },
    stores_in_stock: [{}],
    image_url: "https://cdn.example/cerave.jpg",
    variants: [],
    ...overrides,
  };
}

test("every row carries exactly one value per column", () => {
  const payload = toCompactPayload({ rows: [row(), row({ id: "p2" })], stores: STORES });
  assert.equal(payload.columns.length, PRICE_COLUMNS.length);
  for (const values of payload.values) {
    assert.equal(
      values.length,
      PRICE_COLUMNS.length,
      "a value array of a different length than the header list shifts every field",
    );
  }
});

test("new columns are only appended, so older indices never move", () => {
  // Appending is the only addition that cannot shift an existing column, and a stored
  // payload written before this column existed must still decode correctly.
  assert.deepEqual(PRICE_COLUMNS.slice(-2), ["suspect_matches", "priority"]);
  assert.equal(PRICE_COLUMNS.at(-3), "image_url");
  assert.equal(PRICE_COLUMNS.filter((name) => name === "image_url").length, 1);
});

test("image_source is NOT carried in the compact payload", () => {
  // The owner's decision: keep it on the server-side row only, so the payload does not
  // double in URL-length growth and the UI does not need to know the source.
  assert.equal(PRICE_COLUMNS.includes("image_source"), false);
  const payload = toCompactPayload({ rows: [row()], stores: STORES });
  assert.equal("image_source" in fromCompactPayload(payload).rows[0], false);
});

test("a row's image survives toCompactPayload -> fromCompactPayload", () => {
  const payload = toCompactPayload({ rows: [row()], stores: STORES });
  const [restored] = fromCompactPayload(payload).rows;
  assert.equal(restored.image_url, "https://cdn.example/cerave.jpg");
});

test("a row with no image round-trips as null", () => {
  const payload = toCompactPayload({ rows: [row({ image_url: null })], stores: STORES });
  assert.equal(fromCompactPayload(payload).rows[0].image_url, null);
});

test("a payload written BEFORE the column existed yields image_url null, not a crash", () => {
  // This is the upgrade path: a stored snapshot lacks the columns appended since.
  // `index.image_url` is undefined, so the read must fall back to null.
  const oldColumns = PRICE_COLUMNS.slice(0, PRICE_COLUMNS.indexOf("image_url"));
  const index = Object.fromEntries(oldColumns.map((name, position) => [name, position]));
  const values = oldColumns.map((name) => {
    const sample = row();
    if (name === "unit_price_ours") return 2.2;
    if (name === "unit_price_competitor") return 1.76;
    if (name === "in_stock_count") return 1;
    if (name === "store_count") return 1;
    if (name === "positions") return "c";
    if (name === "stock_states") return "i";
    if (name === "editions") return "s";
    if (name === "store_ids") return "0";
    return sample[name] ?? null;
  });
  const payload = {
    columns: oldColumns,
    values: [values],
    total: 1,
    filter_options: { brands: [], stores: STORES, families: [] },
  };
  assert.equal(values.length, index.store_count + 1);

  const restored = fromCompactPayload(payload).rows[0];
  assert.equal(restored.image_url, null, "an absent column must read as null");
  assert.equal(restored.suspect_matches, 0);
  // And the rest still decodes: the appended column did not disturb any other index.
  assert.equal(restored.name, "CeraVe Moisturising Cream 454g");
  assert.equal(restored.our_price, 1000);
  assert.equal(restored.gap_pct, -20);
  assert.equal(restored.store_count, 1);
  assert.deepEqual(restored.positions, ["competitor_cheaper"]);
});

test("the restored row keeps variants empty, as the list contract requires", () => {
  const payload = toCompactPayload({ rows: [row()], stores: STORES });
  assert.deepEqual(fromCompactPayload(payload).rows[0].variants, []);
});

test("every other field still round-trips unchanged", () => {
  const payload = toCompactPayload({ rows: [row()], stores: STORES });
  const restored = fromCompactPayload(payload).rows[0];
  assert.equal(restored.id, "p1");
  assert.equal(restored.brand_key, "cerave");
  assert.equal(restored.sku, "CER-454");
  assert.equal(restored.our_regular, 1200);
  assert.equal(restored.status, "matched");
  assert.equal(restored.offers_available, 1);
  assert.deepEqual(restored.cheapest, {
    store_id: "s1",
    store_domain: "alpha.lk",
    price_lkr: 800,
    offer_id: "o1",
  });
  assert.equal(restored.confidence, "confirmed");
  assert.deepEqual(restored.stock_states, ["in_stock"]);
  assert.deepEqual(restored.editions, ["same"]);
  assert.equal(restored.max_cheaper_gap_pct, 20);
  assert.deepEqual(restored.size, { value: 454, unit: "g" });
  assert.equal(restored.in_stock_count, 1);
  assert.equal(restored.store_count, 1);
  assert.deepEqual(restored.unit_price, { ours: 2.2, competitor: 1.76 });
});
