import test from "node:test";
import assert from "node:assert/strict";

import { STOCK_EVENT_TYPES, stockTransition } from "../src/lib/productIntel/constants.js";
import { reasonLabel, stockLabel } from "../src/lib/productIntel/format.js";

test("a stock event is recognised as a stock event, not a price change", () => {
  assert.equal(STOCK_EVENT_TYPES.has("sold_out"), true);
  assert.equal(STOCK_EVENT_TYPES.has("back_in_stock"), true);
  assert.equal(STOCK_EVENT_TYPES.has("price_decrease"), false);
});

test("sold out shows the stock transition, never a zero price delta", () => {
  assert.equal(stockTransition("sold_out", "in_stock", "out_of_stock"), "In stock → Out of stock");
  assert.equal(stockTransition("back_in_stock", "out_of_stock", "in_stock"), "Out of stock → In stock");
});

test("a stock transition falls back to the event type when a side is unknown", () => {
  assert.equal(stockTransition("sold_out", "", ""), "In stock → Out of stock");
  assert.equal(stockTransition("back_in_stock", "", ""), "Out of stock → In stock");
  assert.equal(stockTransition("sold_out", "in_stock", "out_of_stock").includes("LKR"), false);
});

test("stock and reason labels are friendly words, not raw identifiers", () => {
  assert.equal(stockLabel("in_stock"), "In stock");
  assert.equal(stockLabel("out_of_stock"), "Out of stock");
  assert.equal(reasonLabel("barcode_conflict"), "Barcode conflict");
  assert.equal(reasonLabel("re_review"), "Re-review");
  assert.equal(reasonLabel("size_ambiguous"), "Size ambiguous");
});
