import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SCRAPE_WINDOW_DAYS,
  SCRAPE_WINDOW_DAYS,
  normalizeScrapeDays,
} from "../src/lib/scrapeWindow.js";

test("the scrape window offers exactly 7, 14 and 30 days", () => {
  assert.deepEqual(SCRAPE_WINDOW_DAYS, [7, 14, 30]);
  assert.equal(DEFAULT_SCRAPE_WINDOW_DAYS, 7);
});

test("normalizeScrapeDays accepts only the allowed choices", () => {
  assert.equal(normalizeScrapeDays(7), 7);
  assert.equal(normalizeScrapeDays("14"), 14);
  assert.equal(normalizeScrapeDays(30), 30);
  assert.equal(normalizeScrapeDays(9), null);
  assert.equal(normalizeScrapeDays("30d"), null);
  assert.equal(normalizeScrapeDays(null), null);
  assert.equal(normalizeScrapeDays(undefined), null);
  assert.equal(normalizeScrapeDays(""), null);
});
