import { test } from "node:test";
import assert from "node:assert/strict";

import { buildBrandResponse } from "../src/lib/productIntel/data.js";
import { buildOfferHistory } from "../src/lib/productIntel/history.js";

const at = (day) => `2026-11-${String(day).padStart(2, "0")}T00:00:00Z`;
const value = (price, stock = "in_stock") => ({ price, stock });
const event = (day, type, previous, current) => ({ observed_at: at(day), event_type: type, previous_value: previous, current_value: current });
const offer = (extra = {}) => ({ created_at: at(1), observed_at: at(20), effective_price_lkr: 900, stock_state: "in_stock", ...extra });

test("price changes become steps from first seen to last seen", () => {
  const history = buildOfferHistory(offer(), [event(10, "price_decrease", value(1000), value(900))]);
  assert.deepEqual(history.points.map((point) => point.price), [1000, 900, 900]);
  assert.equal(history.firstSeen, Date.parse(at(1)));
  assert.equal(history.lastSeen, Date.parse(at(20)));
  assert.equal(history.priceChanged, true);
  assert.deepEqual(history.stockChanges, []);
});

test("a stock-only history keeps one price and marks both changes", () => {
  const history = buildOfferHistory(offer(), [
    event(8, "back_in_stock", value(900, "out_of_stock"), value(900)),
    event(5, "sold_out", value(900), value(900, "out_of_stock")),
  ]);
  assert.equal(history.priceChanged, false);
  assert.equal(history.unchangedSince, Date.parse(at(1)));
  assert.deepEqual(history.stockChanges.map((change) => change.stock), ["out_of_stock", "in_stock"]);
});

test("an offer with no events is one price, and a removal carries no price", () => {
  const quiet = buildOfferHistory(offer(), []);
  assert.equal(quiet.priceChanged, false);
  assert.equal(quiet.currentPrice, 900);
  const removed = buildOfferHistory(offer(), [event(15, "removed_product", value(900), { first_missing_scan_id: "x" })]);
  assert.equal(removed.removedAt, Date.parse(at(15)));
  assert.equal(removed.priceChanged, false);
});

test("a new product has no previous value, and no price at all is empty", () => {
  const fresh = buildOfferHistory(offer(), [event(1, "new_product", null, value(900))]);
  assert.equal(fresh.points[0].price, 900);
  assert.deepEqual(buildOfferHistory(offer({ effective_price_lkr: null }), []).points, []);
  assert.deepEqual(buildOfferHistory(null, []).points, []);
});

test("brand presence lists only brands we carry, even from an old link", () => {
  const row = (brand_key, carried) => ({ brand_key, label: brand_key, carried, cells: {}, competitor_stores_carrying: 1 });
  const response = buildBrandResponse([row("ours", true), row("theirs", false)], new URLSearchParams("carried=no&group=all"));
  assert.deepEqual(response.rows.map((item) => item.brand_key), ["ours"]);
  assert.equal(response.group_counts.all, 1);
});
