import test from "node:test";
import assert from "node:assert/strict";

import {
  ADS_PER_COMPETITOR_STORAGE_KEY,
  DEFAULT_ADS_PER_COMPETITOR,
  MAX_ADS_PER_COMPETITOR,
  MIN_ADS_PER_COMPETITOR,
  estimatedCostUsd,
  estimatedItems,
  formatEstimate,
  isAdsPerCompetitorValid,
  itemsPerPlatform,
  parseAdsPerCompetitor,
  rememberAdsPerCompetitor,
  rememberedAdsPerCompetitor,
  runEstimateLines,
  stepAdsPerCompetitor,
} from "../src/lib/adsPerCompetitor.js";

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    dump: () => ({ ...data }),
  };
}

test("the default is 2 and the cap is 10", () => {
  assert.equal(DEFAULT_ADS_PER_COMPETITOR, 2);
  assert.equal(MIN_ADS_PER_COMPETITOR, 1);
  assert.equal(MAX_ADS_PER_COMPETITOR, 10);
});

test("the route accepts only a whole number from 1 to 10", () => {
  for (const value of [1, 2, 5, 10]) assert.equal(isAdsPerCompetitorValid(value), true, `${value}`);
  for (const value of [0, 11, -1, 2.5, "2", null, undefined, true]) {
    assert.equal(isAdsPerCompetitorValid(value), false, `${value} must be rejected`);
  }
});

test("the stepper clamps instead of going out of range", () => {
  assert.equal(stepAdsPerCompetitor(2, 1), 3);
  assert.equal(stepAdsPerCompetitor(10, 1), 10);
  assert.equal(stepAdsPerCompetitor(1, -1), 1);
  assert.equal(stepAdsPerCompetitor("junk", 1), 3, "an unreadable value falls back to the default");
});

test("the estimate is competitors x max(10, N)", () => {
  assert.equal(itemsPerPlatform(2), 10);
  assert.equal(itemsPerPlatform(10), 10);
  assert.equal(estimatedItems(5, 2), 50);
  assert.equal(estimatedItems(5, 12), 50, "N above the cap never inflates the request");
  assert.equal(estimatedItems(0, 2), 0);
  assert.ok(estimatedCostUsd(5, 2) > 0);
  assert.equal(formatEstimate(0), "$0.000");
});

test("the remembered choice survives and a blocked storage never throws", () => {
  const storage = fakeStorage();
  assert.equal(rememberedAdsPerCompetitor(storage), 2);
  rememberAdsPerCompetitor(storage, 7);
  assert.equal(storage.dump()[ADS_PER_COMPETITOR_STORAGE_KEY], "7");
  assert.equal(rememberedAdsPerCompetitor(storage), 7);
  rememberAdsPerCompetitor(storage, 99);
  assert.equal(rememberedAdsPerCompetitor(storage), 2, "an out-of-range value is never remembered");

  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(rememberedAdsPerCompetitor(broken), 2);
  assert.equal(rememberAdsPerCompetitor(broken, 4), 4);
});

test("the popup's two lines name the count and the estimate", () => {
  const lines = runEstimateLines(3, 2);
  assert.equal(lines.items, 30);
  assert.match(lines.itemsLabel, /3 competitor\(s\) x max\(10, 2\) = 30 Apify items/);
  assert.match(lines.costLabel, /^Estimated cost \$/);
  assert.equal(parseAdsPerCompetitor("4"), 4);
  assert.equal(parseAdsPerCompetitor("41"), 2);
});
