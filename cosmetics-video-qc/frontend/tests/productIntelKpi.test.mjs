import test from "node:test";
import assert from "node:assert/strict";

import {
  acceptsMatch,
  availableOffer,
  computeKpis,
  pricePosition,
  priceRatio,
  recordStatus,
} from "../src/lib/productIntel/kpi.js";

const health = [
  { store_id: "s1", status: "complete", scope: "full_catalogue" },
  { store_id: "s2", status: "complete", scope: "full_catalogue" },
];

const match = (id, ownId, offerId, overrides = {}) => ({
  id,
  own_variant_id: ownId,
  offer_id: offerId,
  state: "accepted",
  confidence: "barcode_verified",
  reason: "barcode",
  evidence: { edition: { relation: "same" } },
  ...overrides,
});

const offer = (id, storeId, price, overrides = {}) => ({
  id,
  store_id: storeId,
  effective_price_lkr: price,
  stock_state: "in_stock",
  currency: "LKR",
  observed_at: "2026-11-20T00:00:00.000Z",
  ...overrides,
});

const records = [
  { id: "own-1", effective_price_lkr: 1000 },
  { id: "own-2", effective_price_lkr: 1000 },
  { id: "own-3", effective_price_lkr: 1000 },
  { id: "own-4", effective_price_lkr: 1000 },
  { id: "own-5", effective_price_lkr: 1000 },
  { id: "own-6", effective_price_lkr: 1000 },
];

function scenario() {
  const offers = {
    o1: offer("o1", "s1", 900),
    "o1-oos": offer("o1-oos", "s1", 800, { stock_state: "out_of_stock" }),
    o2: offer("o2", "s2", 1020),
    "o2-usd": offer("o2-usd", "s2", 900, { currency: "USD" }),
    o3: offer("o3", "s1", 1300),
    o6: offer("o6", "s1", 900),
  };
  const matches = {
    "own-1": [match("m1", "own-1", "o1"), match("m1-oos", "own-1", "o1-oos")],
    "own-2": [match("m2", "own-2", "o2"), match("m2-usd", "own-2", "o2-usd")],
    "own-3": [
      match("m3", "own-3", "o3", {
        state: "pending",
        confidence: "name_strong",
        reason: "strong_name",
        evidence: { edition: { relation: "not_stated" } },
      }),
    ],
    "own-4": [],
    "own-5": [],
    "own-6": [
      match("m6", "own-6", "o6", {
        state: "pending",
        confidence: "barcode_verified",
        reason: "edition_unverified",
        evidence: { edition: { relation: "unverified" } },
      }),
    ],
  };
  return { offers, matches };
}

test("record status partitions excluded, matched, candidate and no-comparable", () => {
  assert.equal(recordStatus({ id: "x" }, [], { trustMode: "strict", storeHealth: health, exclusionReason: "Bundle" }).status, "excluded");
  assert.equal(recordStatus({ id: "x" }, [match("m", "x", "o")], { trustMode: "strict", storeHealth: health }).status, "matched");
  assert.equal(
    recordStatus({ id: "x" }, [match("m", "x", "o", { state: "pending", confidence: "name_strong", reason: "strong_name" })], {
      trustMode: "strict",
      storeHealth: health,
    }).status,
    "could_not_verify",
  );
  assert.equal(recordStatus({ id: "x" }, [], { trustMode: "strict", storeHealth: health }).status, "no_comparable_offer");
});

test("one mode: a strong name alone is never accepted, and a legacy expanded value changes nothing", () => {
  const strong = match("m", "x", "o", { state: "pending", confidence: "name_strong", reason: "strong_name" });
  assert.equal(acceptsMatch(strong), false);
  assert.equal(acceptsMatch(strong, "expanded"), false);
  const conflict = match("m", "x", "o", { state: "pending", confidence: "barcode_conflict", reason: "barcode_conflict" });
  assert.equal(acceptsMatch(conflict, "expanded"), false);
});

test("available offers exclude out-of-stock, non-LKR, removed and unverified editions", () => {
  const base = offer("o", "s1", 900);
  const good = match("m", "x", "o");
  assert.ok(availableOffer(base, good, { trustMode: "strict" }));
  assert.equal(availableOffer({ ...base, stock_state: "out_of_stock" }, good, { trustMode: "strict" }), null);
  assert.equal(availableOffer({ ...base, currency: "USD" }, good, { trustMode: "strict" }), null);
  assert.equal(availableOffer({ ...base, removed_at: "2026-11-21T00:00:00Z" }, good, { trustMode: "strict" }), null);
  const unverified = match("m", "x", "o", { evidence: { edition: { relation: "unverified" } } });
  assert.equal(availableOffer(base, unverified, { trustMode: "strict" }), null);
});

test("price position boundaries use the 2% tolerance", () => {
  assert.equal(priceRatio(1000, 900), 0.9);
  assert.equal(pricePosition(0.979), "competitor_cheaper");
  assert.equal(pricePosition(0.98), "tie");
  assert.equal(pricePosition(1.02), "tie");
  assert.equal(pricePosition(1.021), "we_cheapest");
});

test("KPI identities hold in strict mode", () => {
  const { offers, matches } = scenario();
  const result = computeKpis(records, matches, offers, {
    trustMode: "strict",
    storeHealth: health,
    storeIds: ["s1", "s2"],
    exclusionReasons: { "own-5": "Bundle SKU" },
    now: new Date("2026-11-25T00:00:00Z"),
  });
  assert.equal(result.totals.all_records, 6);
  assert.equal(result.totals.excluded, 1);
  assert.equal(result.totals.matched, 2);
  assert.equal(result.totals.matched_with_available_offer, 2);
  assert.equal(result.totals.no_comparable_offer, 1);
  assert.equal(result.totals.could_not_verify, 2);
  assert.equal(result.totals.matched + result.totals.no_comparable_offer + result.totals.could_not_verify + result.totals.excluded, 6);
  assert.equal(result.price_position.competitor_cheaper, 1);
  assert.equal(result.price_position.tie, 1);
  assert.equal(result.price_position.we_cheapest, 0);
  assert.equal(result.price_position.denominator, 2);
  assert.equal(result.matching_coverage.pct, 40);
  assert.deepEqual(result.causes, { candidate: 1, edition_unverified: 1 });
  assert.equal(result.checks.partition_ok, true);
});

test("store bars are keyed by store id even when health arrives out of order", () => {
  const offers = { o1: offer("o1", "s1", 900), o2: offer("o2", "s2", 1300) };
  const matches = {
    "own-1": [match("m1", "own-1", "o1")],
    "own-2": [match("m2", "own-2", "o2")],
  };
  const reversedHealth = [
    { store_id: "s2", status: "complete", scope: "full_catalogue" },
    { store_id: "s1", status: "complete", scope: "full_catalogue" },
  ];
  const records = [
    { id: "own-1", effective_price_lkr: 1000 },
    { id: "own-2", effective_price_lkr: 1000 },
  ];
  const result = computeKpis(records, matches, offers, {
    trustMode: "strict",
    storeHealth: reversedHealth,
    storeIds: ["s1", "s2"],
  });
  const bars = Object.fromEntries(result.store_bars.map((bar) => [bar.store_id, bar]));
  assert.equal(bars.s1.available, 1);
  assert.equal(bars.s1.competitor_cheaper, 1);
  assert.equal(bars.s1.we_cheapest, 0);
  assert.equal(bars.s2.available, 1);
  assert.equal(bars.s2.we_cheapest, 1);
});

test("a legacy expanded trust value behaves exactly as the single mode", () => {
  const { offers, matches } = scenario();
  const strict = computeKpis(records, matches, offers, {
    storeHealth: health,
    storeIds: ["s1", "s2"],
    exclusionReasons: { "own-5": "Bundle SKU" },
    now: new Date("2026-11-25T00:00:00Z"),
  });
  const expanded = computeKpis(records, matches, offers, {
    trustMode: "expanded",
    storeHealth: health,
    storeIds: ["s1", "s2"],
    exclusionReasons: { "own-5": "Bundle SKU" },
    now: new Date("2026-11-25T00:00:00Z"),
  });
  assert.deepEqual(expanded, strict);
  assert.equal(expanded.totals.matched, 2);
  assert.equal(expanded.statuses["own-3"], "could_not_verify");
});
