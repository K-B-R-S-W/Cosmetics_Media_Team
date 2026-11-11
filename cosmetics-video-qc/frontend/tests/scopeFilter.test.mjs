import test from "node:test";
import assert from "node:assert/strict";

import { groupCounts, normalizeScope, ownNameSet, platformCountsFor, rowIsOwn, scopeRows } from "../src/lib/scope.js";

// Raw DB-shaped rows: competitor_name only, no isOwn.
const ROWS = [
  { competitor_name: "Cosmetics.lk", platform: "instagram" },
  { competitor_name: " Cosmetics.LK ", platform: "tiktok" },
  { competitor_name: "Spa Ceylon", platform: "instagram" },
  { competitor_name: "Janet", platform: "tiktok" },
];

test("P31 own means the competitors.is_own name, trimmed and case-insensitive", () => {
  const own = ownNameSet(["Cosmetics.lk"]);
  assert.equal(rowIsOwn(ROWS[0], own), true);
  assert.equal(rowIsOwn(ROWS[1], own), true);
  assert.equal(rowIsOwn(ROWS[2], own), false);
});

test("P31 scope partitions every row exactly once", () => {
  const own = ownNameSet(["Cosmetics.lk"]);
  const ours = scopeRows(ROWS, "own", own);
  const competitors = scopeRows(ROWS, "competitors", own);
  const all = scopeRows(ROWS, "all", own);
  assert.equal(ours.length + competitors.length, all.length);
  assert.equal(competitors.some((row) => rowIsOwn(row, own)), false);
  assert.equal(ours.every((row) => rowIsOwn(row, own)), true);
  assert.deepEqual(ours.map((row) => row.platform), ["instagram", "tiktok"]);
});

test("P31 an unknown scope falls back to all and counts follow the rows", () => {
  assert.equal(normalizeScope("bogus"), "all");
  const own = ownNameSet(["Cosmetics.lk"]);
  assert.deepEqual(platformCountsFor(scopeRows(ROWS, "own", own)), { instagram: 1, tiktok: 1 });
  assert.deepEqual(platformCountsFor(scopeRows(ROWS, "competitors", own)), { instagram: 1, tiktok: 1 });
});

test("P31c grouped counts use competitor_name only and add up to the total", () => {
  const own = ownNameSet(["Cosmetics.lk"]);
  const rows = [
    { competitor_name: "Cosmetics.lk", platform: "instagram" },
    { competitor_name: "Cosmetics.lk", platform: "tiktok" },
    { competitor_name: "Janet", platform: "instagram" },
    { competitor_name: "Spa Ceylon", platform: "instagram" },
  ];
  assert.deepEqual(groupCounts(scopeRows(rows, "own", own)), { "Cosmetics.lk": 2 });
  assert.deepEqual(groupCounts(scopeRows(rows, "competitors", own)), { Janet: 1, "Spa Ceylon": 1 });
  const all = groupCounts(rows);
  assert.equal(Object.values(all).reduce((sum, n) => sum + n, 0), rows.length);
});
