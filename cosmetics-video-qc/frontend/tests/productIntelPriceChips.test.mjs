import test from "node:test";
import assert from "node:assert/strict";

import {
  PRICE_POSITION_CLASSES,
  filterPriceRows,
  pricePositionClass,
  pricePositionCounts,
  sortPriceRows,
} from "../src/lib/productIntel/filters.js";

/**
 * CHECKPOINT 13 D15.5: the chips must be EXCLUSIVE and must add up.
 *
 * The owner's real screenshot showed 1,239 / 254 / 91 / 191 / 799. The four
 * exclusive chips summed to 1,335 because a row can hold several positions and
 * every chip counted any membership, and "799 no competitor offer" mixed two
 * causes (no match at all, and matches that are all out of stock).
 *
 * These tests pin the arithmetic so it cannot drift again, and they pin the
 * exact definitions the UI comment states.
 */

function row(overrides = {}) {
  return {
    id: overrides.id || `row-${Math.random()}`,
    offers_available: 1,
    offers_total: 1,
    gap_pct: 0,
    positions: [],
    store_ids: [],
    stock_states: [],
    ...overrides,
  };
}

test("the five classes partition every row exactly once", () => {
  const rows = [
    row({ id: "a", gap_pct: -59.8, offers_available: 2 }),
    row({ id: "b", gap_pct: -3.1, offers_available: 1 }),
    row({ id: "c", gap_pct: 0, offers_available: 1 }),
    row({ id: "d", gap_pct: 1.9, offers_available: 1 }),
    row({ id: "e", gap_pct: 24.6, offers_available: 1 }),
    row({ id: "f", offers_available: 0, offers_total: 9 }),
    row({ id: "g", offers_available: 0, offers_total: 0 }),
  ];
  const counts = pricePositionCounts(rows);
  assert.equal(counts.all, 7);
  assert.equal(counts.competitor_cheaper, 2);
  assert.equal(counts.tie, 2);
  assert.equal(counts.we_cheapest, 1);
  assert.equal(counts.no_stock, 1);
  assert.equal(counts.no_offer, 1);
  const sum = PRICE_POSITION_CLASSES.reduce((total, key) => total + counts[key], 0);
  assert.equal(sum, counts.all, "the exclusive chips must add up to All");
});

test("a row with several positions is counted once", () => {
  // The real St. Ives row: competitor cheaper AND we are cheapest on another
  // store. It is one row, so exactly one chip may count it.
  const many = row({ positions: ["competitor_cheaper", "we_cheapest"], gap_pct: -59.8 });
  const counts = pricePositionCounts([many]);
  assert.equal(counts.competitor_cheaper, 1);
  assert.equal(counts.we_cheapest, 0, "the row is not double counted");
  assert.equal(counts.all, 1);
});

test("'no offer in stock' is its own chip, separate from 'no competitor offer'", () => {
  // This is the split that explains the owner's 799.
  const outOfStock = row({ offers_available: 0, offers_total: 6, stock_states: ["out_of_stock"] });
  const neverMatched = row({ offers_available: 0, offers_total: 0 });
  assert.equal(pricePositionClass(outOfStock), "no_stock");
  assert.equal(pricePositionClass(neverMatched), "no_offer");

  const counts = pricePositionCounts([outOfStock, neverMatched]);
  assert.equal(counts.no_stock, 1);
  assert.equal(counts.no_offer, 1);
});

test("±2% is the tolerance band and it is inclusive", () => {
  assert.equal(pricePositionClass(row({ gap_pct: -2.0 })), "tie");
  assert.equal(pricePositionClass(row({ gap_pct: 2.0 })), "tie");
  assert.equal(pricePositionClass(row({ gap_pct: -2.01 })), "competitor_cheaper");
  assert.equal(pricePositionClass(row({ gap_pct: 2.01 })), "we_cheapest");
});

test("each chip's count equals the rows it selects", () => {
  const rows = [
    row({ id: "a", gap_pct: -10, store_ids: ["s1"] }),
    row({ id: "b", gap_pct: -0.5, store_ids: ["s1"] }),
    row({ id: "c", gap_pct: 8, store_ids: ["s2"] }),
    row({ id: "d", offers_available: 0, offers_total: 3, store_ids: ["s2"] }),
    row({ id: "e", offers_available: 0, offers_total: 0 }),
  ];
  const counts = pricePositionCounts(rows);

  for (const key of [...PRICE_POSITION_CLASSES, ""]) {
    const selected = filterPriceRows(rows, {
      brand: "",
      store: "",
      status: "",
      position: key,
      stock: "",
      minGap: null,
      edition: "",
      family: "",
      q: "",
    });
    const expected = key ? counts[key] : counts.all;
    assert.equal(
      selected.length,
      expected,
      `chip "${key || "all"}" says ${expected} but selects ${selected.length}`,
    );
  }
});

test("filters other than the chip still narrow the rows without breaking the partition", () => {
  const rows = [
    row({ id: "a", gap_pct: -10, brand_key: "cerave", store_ids: ["s1"] }),
    row({ id: "b", gap_pct: 8, brand_key: "cerave", store_ids: ["s1"] }),
    row({ id: "c", gap_pct: -10, brand_key: "nivea", store_ids: ["s2"] }),
  ];
  const counts = pricePositionCounts(rows);
  assert.equal(counts.all, 3);

  const brandOnly = filterPriceRows(rows, {
    brand: "cerave",
    store: "",
    status: "",
    position: "",
    stock: "",
    minGap: null,
    edition: "",
    family: "",
    q: "",
  });
  assert.equal(brandOnly.length, 2, "the chip counts stay over the full base; the row filter narrows");
});

test("sorting never changes which class a row belongs to", () => {
  const rows = [row({ id: "a", gap_pct: -10 }), row({ id: "b", gap_pct: 8 })];
  const sorted = sortPriceRows(rows, "gap_pct", "desc");
  assert.equal(pricePositionClass(sorted[0]), "we_cheapest");
  assert.equal(pricePositionClass(sorted[1]), "competitor_cheaper");
});
