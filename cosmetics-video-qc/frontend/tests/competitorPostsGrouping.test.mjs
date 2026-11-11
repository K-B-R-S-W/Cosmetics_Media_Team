import test from "node:test";
import assert from "node:assert/strict";

import { groupPostsByCompetitor } from "../src/lib/competitorPosts.js";

const post = (competitor, platform, id, date = null) => ({ competitor, platform, id, date });

test("P19 rails are ordered by each brand's most recent post, newest first", () => {
  const groups = groupPostsByCompetitor([
    post("orion xo", "instagram", 1, "2026-10-01"),
    post("Janet", "tiktok", 2, "2026-11-02"),
    post("blushme", "facebook", 3, "2026-10-20"),
  ]);
  assert.deepEqual(groups.map((group) => group.key), ["janet", "blushme", "orion xo"]);
  assert.deepEqual(groups.map((group) => group.competitor), ["Janet", "blushme", "orion xo"]);
});

test("P19 brands with no date at all sort last, alphabetically", () => {
  const groups = groupPostsByCompetitor([
    post("zeta", "tiktok", 1),
    post("alpha", "tiktok", 2),
    post("Janet", "tiktok", 3, "2026-11-02"),
  ]);
  assert.deepEqual(groups.map((group) => group.key), ["janet", "alpha", "zeta"]);
});

test("P10 names differing only by case or whitespace merge, and the label is cleaned", () => {
  const groups = groupPostsByCompetitor([
    post("Kiki  beauty", "tiktok", 1, "2026-11-01"),
    post(" kiki beauty ", "facebook", 2, "2026-11-02"),
    post("KIKI BEAUTY", "instagram", 3, "2026-11-03"),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].competitor, "Kiki beauty");
  assert.equal(groups[0].count, 3);
});

test("P19 posts inside a rail are newest first whatever order they arrive in", () => {
  const groups = groupPostsByCompetitor([
    post("Janet", "tiktok", "oldest", "2026-10-01"),
    post("Janet", "tiktok", "newest", "2026-11-02"),
    post("Janet", "tiktok", "middle", "2026-10-15"),
  ]);
  assert.deepEqual(groups[0].ads.map((entry) => entry.id), ["newest", "middle", "oldest"]);
});

test("P19 equal dates inside a rail break on id, so the order is stable", () => {
  const groups = groupPostsByCompetitor([
    post("Janet", "tiktok", "c", "2026-11-02"),
    post("Janet", "tiktok", "a", "2026-11-02"),
    post("Janet", "tiktok", "b", "2026-11-02"),
  ]);
  assert.deepEqual(groups[0].ads.map((entry) => entry.id), ["a", "b", "c"]);
});

test("P10 the per-platform breakdown uses the fixed order and the real counts", () => {
  const groups = groupPostsByCompetitor([
    post("Janet", "facebook", 1),
    post("Janet", "tiktok", 2),
    post("Janet", "instagram", 3),
    post("Janet", "instagram", 4),
  ]);
  assert.deepEqual(groups[0].platforms.map((entry) => `${entry.label} ${entry.count}`), [
    "Instagram 2", "TikTok 1", "Facebook 1",
  ]);
});

test("P10 a post with no platform or no competitor never breaks the grouping", () => {
  const groups = groupPostsByCompetitor([post("", "tiktok", 1), post("Janet", null, 2)]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find((group) => group.key === "janet").platforms, []);
});

test("P10 an empty feed gives no groups", () => {
  assert.deepEqual(groupPostsByCompetitor([]), []);
});
