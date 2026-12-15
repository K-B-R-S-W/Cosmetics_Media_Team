import test from "node:test";
import assert from "node:assert/strict";
import { compareBarsByPlatform, rankCompareRows } from "../src/lib/socialKpiCompare.js";

const row = (account, followers, extra = {}) => ({
  account, platform: "instagram", metric: "followers", monthEndValue: followers, cadence: { posts: 1 }, ...extra,
});

test("a reference-only account takes no rank and does not push others down", () => {
  const rows = [row("Giant", 900_000, { referenceOnly: true }), row("Alpha", 500), row("Beta", 300)];
  const ranked = rankCompareRows(rows, { platform: "instagram", sortKey: "followers", sortDir: "desc" });
  const byName = Object.fromEntries(ranked.map((r) => [r.account, r.rank]));
  assert.deepEqual(byName, { Giant: null, Alpha: 1, Beta: 2 });
  assert.equal(ranked.find((r) => r.account === "Giant").referenceOnly, true);
});

test("without reference-only accounts the ranking is unchanged", () => {
  const ranked = rankCompareRows([row("Alpha", 500), row("Beta", 900)], { platform: "instagram" });
  assert.deepEqual(Object.fromEntries(ranked.map((r) => [r.account, r.rank])), { Beta: 1, Alpha: 2 });
});

test("bar scale ignores a reference-only giant", () => {
  const [group] = compareBarsByPlatform([row("Giant", 900_000, { referenceOnly: true }), row("Alpha", 500), row("Beta", 250)]);
  assert.equal(group.max, 500);
  assert.equal(group.bars.find((b) => b.account === "Beta").percent, 50);
  assert.equal(group.bars.find((b) => b.account === "Giant").percent, 100);
  assert.equal(group.bars.find((b) => b.account === "Giant").referenceOnly, true);
});
