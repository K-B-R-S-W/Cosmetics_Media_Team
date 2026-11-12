import test from "node:test";
import assert from "node:assert/strict";

import {
  compareBarsByPlatform,
  formatMixLabel,
  rankCompareRows,
} from "../src/lib/socialKpiCompare.js";

const row = (account, platform, followers, extra = {}) => ({
  account,
  platform,
  isOwn: false,
  monthEndValue: followers,
  change: extra.change ?? null,
  engagement: extra.engagement ?? null,
  cadence: {
    perWeek: extra.perWeek ?? 0,
    targetPerWeek: 5,
    onTarget: (extra.perWeek ?? 0) >= 4,
    posts: extra.posts ?? 0,
    mix: extra.mix ?? { reel: 0, carousel: 0, photo: 0, other: 0 },
  },
  ...extra,
});

test("P20 ranks are among the visible rows only", () => {
  const rows = [
    row("Janet", "instagram", 1000),
    row("Spa Ceylon", "instagram", 5000, { isOwn: true }),
    row("Blushme", "tiktok", 7000),
    row("Glow Skin", "instagram", null),
  ];
  const all = rankCompareRows(rows, { platform: "all" });
  assert.deepEqual(all.map((entry) => `${entry.account}:${entry.rank}`), [
    "Blushme:1", "Spa Ceylon:2", "Janet:3", "Glow Skin:4",
  ]);
  const instagram = rankCompareRows(rows, { platform: "instagram" });
  assert.deepEqual(instagram.map((entry) => `${entry.account}:${entry.rank}`), [
    "Spa Ceylon:1", "Janet:2", "Glow Skin:3",
  ]);
});

test("P20 sorting by engagement reorders the display but keeps followers ranks", () => {
  const rows = [
    row("Janet", "instagram", 1000, { engagement: 0.01 }),
    row("Spa Ceylon", "instagram", 5000, { isOwn: true, engagement: 0.03 }),
    row("Blushme", "tiktok", 7000, { engagement: 0.02 }),
  ];
  const byEngagement = rankCompareRows(rows, { sortKey: "engagement", sortDir: "desc" });
  assert.deepEqual(byEngagement.map((entry) => entry.account), ["Spa Ceylon", "Blushme", "Janet"]);
  assert.deepEqual(byEngagement.map((entry) => entry.rank), [2, 1, 3]);
});

test("P20 missing readings sort last in every numeric column", () => {
  const rows = [row("A", "instagram", null), row("B", "instagram", 10, { change: null })];
  const sorted = rankCompareRows(rows, { sortKey: "followers", sortDir: "desc" });
  assert.deepEqual(sorted.map((entry) => entry.account), ["B", "A"]);
});

test("P20 own rows stay flagged and the mix label is compact", () => {
  const rows = [row("Cosmetics.lk", "instagram", 12000, {
    isOwn: true, mix: { reel: 3, carousel: 1, photo: 2, other: 1 },
  })];
  const [entry] = rankCompareRows(rows);
  assert.equal(entry.isOwn, true);
  assert.equal(entry.mixLabel, "R3 · C1 · P2");
  assert.equal(formatMixLabel({ reel: 0, carousel: 0, photo: 0, other: 0 }), "—");
});

test("P20 YouTube bars are labelled with the subscribers metric", () => {
  const rows = [
    row("Cosmetics.lk", "instagram", 3000, { isOwn: true, metric: "followers" }),
    row("Glow Skin", "youtube", 9000, { metric: "subscribers" }),
  ];
  const groups = compareBarsByPlatform(rankCompareRows(rows));
  assert.equal(groups.find((group) => group.platform === "youtube").metric, "subscribers");
  assert.equal(groups.find((group) => group.platform === "instagram").metric, "followers");
});

test("P20 the bar chart groups per platform and highlights our bars", () => {
  const rows = [
    row("Janet", "instagram", 1000),
    row("Cosmetics.lk", "instagram", 3000, { isOwn: true }),
    row("Blushme", "tiktok", 6000),
  ];
  const groups = compareBarsByPlatform(rankCompareRows(rows));
  assert.deepEqual(groups.map((group) => group.platform), ["instagram", "tiktok"]);
  const instagram = groups.find((group) => group.platform === "instagram");
  assert.equal(instagram.max, 3000);
  assert.equal(instagram.bars[0].account, "Cosmetics.lk");
  assert.equal(instagram.bars[0].isOwn, true);
  assert.equal(instagram.bars[0].percent, 100);
  assert.equal(instagram.bars[1].percent, 33.33333333333333);
  assert.equal(groups.find((group) => group.platform === "tiktok").bars[0].isOwn, false);
});
