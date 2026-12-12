import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  ADS_PER_COMPETITOR_STORAGE_KEY,
  DEFAULT_ADS_PER_COMPETITOR,
  ITEMS_REQUESTED_PER_PLATFORM,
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

test("the default is 2 and the cap is 30", () => {
  assert.equal(DEFAULT_ADS_PER_COMPETITOR, 2);
  assert.equal(MIN_ADS_PER_COMPETITOR, 1);
  assert.equal(MAX_ADS_PER_COMPETITOR, 30);
});

test("the route accepts only a whole number from 1 to 30", () => {
  for (const value of [1, 2, 5, 30]) assert.equal(isAdsPerCompetitorValid(value), true, `${value}`);
  for (const value of [0, 31, -1, 2.5, "2", null, undefined, true]) {
    assert.equal(isAdsPerCompetitorValid(value), false, `${value} must be rejected`);
  }
});

test("the stepper clamps instead of going out of range", () => {
  assert.equal(stepAdsPerCompetitor(2, 1), 3);
  assert.equal(stepAdsPerCompetitor(30, 1), 30);
  assert.equal(stepAdsPerCompetitor(1, -1), 1);
  assert.equal(stepAdsPerCompetitor("junk", 1), 3, "an unreadable value falls back to the default");
});

test("the request size matches the backend constant (parity)", () => {
  const source = readFileSync(
    new URL("../../backend/config/competitor_check.py", import.meta.url), "utf8",
  );
  const match = source.match(/^ITEMS_REQUESTED_PER_PLATFORM\s*=\s*(\d+)/m);
  assert.ok(match, "backend constant ITEMS_REQUESTED_PER_PLATFORM not found");
  assert.equal(ITEMS_REQUESTED_PER_PLATFORM, Number(match[1]));
});

test("the estimate is competitors x max(30, N)", () => {
  assert.equal(itemsPerPlatform(2), 30);
  assert.equal(itemsPerPlatform(10), 30);
  assert.equal(itemsPerPlatform(30), 30);
  assert.equal(estimatedItems(5, 2), 150);
  assert.equal(estimatedItems(5, 31), 150, "N above the cap falls back to the default, never inflates the request");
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
  const lines = runEstimateLines(3, 30);
  assert.equal(lines.items, 90);
  assert.match(lines.itemsLabel, /3 competitor\(s\) x max\(30, 30\) = 90 Apify items/);
  assert.match(lines.costLabel, /^Estimated ads cost \$/);
  assert.match(lines.costLabel, /profile snapshots are charged per brand on top/);
  assert.equal(parseAdsPerCompetitor("4"), 4);
  assert.equal(parseAdsPerCompetitor("41"), 2);
});
