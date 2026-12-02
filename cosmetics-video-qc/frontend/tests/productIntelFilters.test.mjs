import test from "node:test";
import assert from "node:assert/strict";

import {
  filterBrandRows,
  filterChangeRows,
  filterPriceRows,
  filterReviewRows,
  paginate,
  parsePage,
  parsePageSize,
  parseTableParams,
  sortPriceRows,
} from "../src/lib/productIntel/filters.js";
import { sortReviewRows } from "../src/lib/productIntel/review.js";

const row = (overrides = {}) => ({
  id: "p1",
  brand_key: "cerave",
  name: "CeraVe Cleanser",
  sku: "CER01",
  status: "matched",
  // CHECKPOINT 13 D15.5: pricePositionClass reads this to decide whether a row
  // has any available offer at all. A fixture without it is indistinguishable
  // from "no offer", so it is part of the row shape here.
  offers_available: 1,
  offers_total: 1,
  store_ids: ["s1"],
  positions: ["competitor_cheaper"],
  stock_states: ["in_stock"],
  editions: ["same"],
  max_cheaper_gap_pct: 12,
  gap_pct: 10,
  gap_lkr: 100,
  our_price: 1000,
  offer_count: 2,
  ...overrides,
});

test("table params clamp page and page size", () => {
  const params = new URLSearchParams("page=0&pageSize=999&sort=name&dir=desc");
  assert.deepEqual(parseTableParams(params), {
    page: 1,
    pageSize: 50,
    sort: "name",
    dir: "desc",
  });
  assert.equal(parsePage("3"), 3);
  assert.equal(parsePageSize("100"), 100);
});

test("price filters apply brand, store, status, position, stock and gap", () => {
  // CHECKPOINT 13 D15.5: `position` now selects an EXCLUSIVE class derived from
  // `gap_pct` (the cheapest available offer), so the fixture must be internally
  // consistent. The old fixture carried `positions: ["competitor_cheaper"]` with a
  // POSITIVE gap of 10, which is "we're cheapest"; that mismatch between the chip
  // label and the rendered gap is exactly the defect D15.5 fixes.
  const rows = [
    row({ gap_pct: -12 }),
    row({ id: "p2", brand_key: "nivea", store_ids: ["s2"], max_cheaper_gap_pct: 4, gap_pct: 4 }),
  ];
  assert.equal(filterPriceRows(rows, { brand: "cerave" }).length, 1);
  assert.equal(filterPriceRows(rows, { store: "s2" }).length, 1);
  assert.equal(filterPriceRows(rows, { status: "matched" }).length, 2);
  assert.equal(filterPriceRows(rows, { position: "competitor_cheaper" }).length, 1);
  assert.equal(filterPriceRows(rows, { position: "we_cheapest" }).length, 1);
  assert.equal(filterPriceRows(rows, { stock: "in_stock" }).length, 2);
  assert.equal(filterPriceRows(rows, { minGap: 10 }).length, 1);
  assert.equal(filterPriceRows(rows, { q: "nivea" }).length, 1);
});

test("D2: edition is no longer a price filter, but rows still carry it", () => {
  // The Edition column, the filter and its URL param were removed from Price
  // Comparison. The data layer keeps `editions` (matching and the Review Queue's
  // `edition_unverified` reason are untouched), so the field is still on the row and
  // passing an `edition` filter must simply be ignored rather than filtering.
  const rows = [
    row({ id: "p1", editions: ["same"] }),
    row({ id: "p2", editions: ["not_stated"] }),
  ];
  assert.equal(filterPriceRows(rows, { edition: "same" }).length, 2);
  assert.equal(filterPriceRows(rows, { edition: "not_stated" }).length, 2);
  // ...while a real filter still works, so the change is not "filters are broken".
  assert.equal(filterPriceRows(rows, { brand: "cerave" }).length, 2);
  assert.equal(rows[0].editions.length, 1, "the row still carries its editions");
});

test("price sorting handles numeric and null values", () => {
  const rows = [
    row({ id: "a", gap_pct: 5 }),
    row({ id: "b", gap_pct: null }),
    row({ id: "c", gap_pct: 20 }),
  ];
  assert.deepEqual(sortPriceRows(rows, "gap_pct", "asc").map((item) => item.id), ["a", "c", "b"]);
  assert.deepEqual(sortPriceRows(rows, "gap_pct", "desc").map((item) => item.id), ["c", "a", "b"]);
});

test("pagination returns a stable slice and total", () => {
  const rows = Array.from({ length: 120 }, (_, index) => row({ id: String(index) }));
  const page = paginate(rows, 2, 50);
  assert.equal(page.total, 120);
  assert.equal(page.page, 2);
  assert.equal(page.pageSize, 50);
  assert.equal(page.pages, 3);
  assert.equal(page.rows[0].id, "50");
});

test("change filters apply type, store, brand, date and matched-only", () => {
  const rows = [
    { event_type: "price_decrease", store_id: "s1", brand_key: "cerave", observed_at: "2026-11-20T10:00:00Z", matched: true, title: "A" },
    { event_type: "sold_out", store_id: "s2", brand_key: "nivea", observed_at: "2026-10-01T10:00:00Z", matched: false, title: "B" },
  ];
  assert.equal(filterChangeRows(rows, { event: "price_decrease" }).length, 1);
  assert.equal(filterChangeRows(rows, { store: "s2" }).length, 1);
  assert.equal(filterChangeRows(rows, { brand: "nivea" }).length, 1);
  assert.equal(filterChangeRows(rows, { matchedOnly: true }).length, 1);
  assert.equal(filterChangeRows(rows, { from: "2026-11-01" }).length, 1);
  assert.equal(filterChangeRows(rows, { to: "2026-10-31" }).length, 1);
});

test("brand filters apply search, carried and state", () => {
  const rows = [
    { brand_key: "cerave", label: "CeraVe", carried: true, cells: { s1: { state: "products_found" } } },
    { brand_key: "nivea", label: "Nivea", carried: false, cells: { s1: { state: "not_detected" } } },
  ];
  assert.equal(filterBrandRows(rows, { q: "cera" }).length, 1);
  assert.equal(filterBrandRows(rows, { carried: "yes" }).length, 1);
  assert.equal(filterBrandRows(rows, { carried: "no" }).length, 1);
  assert.equal(filterBrandRows(rows, { state: "not_detected" }).length, 1);
});

test("review rows sort barcode conflicts first and strong names last", () => {
  const rows = [
    { id: "strong", reason: "strong_name", created_at: "2026-11-25T09:00:00Z" },
    { id: "medium", reason: "medium_name", created_at: "2026-11-25T09:01:00Z" },
    { id: "barcode", reason: "barcode_conflict", created_at: "2026-11-25T09:02:00Z" },
    { id: "edition", reason: "edition_unverified", created_at: "2026-11-25T09:03:00Z" },
  ];
  assert.deepEqual(sortReviewRows(rows).map((item) => item.id), ["barcode", "edition", "medium", "strong"]);
  assert.deepEqual(filterReviewRows(rows, { reason: "strong_name" }).map((item) => item.id), ["strong"]);
});
