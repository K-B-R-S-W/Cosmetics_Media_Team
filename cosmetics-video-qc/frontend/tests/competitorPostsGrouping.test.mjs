import test from "node:test";
import assert from "node:assert/strict";

import { groupPostsByCompetitor } from "../src/lib/competitorPosts.js";

const post = (competitor, platform, id) => ({ competitor, platform, id });

test("P10 posts group per competitor, A-Z and case-insensitive", () => {
  const groups = groupPostsByCompetitor([
    post("orion xo", "instagram", 1),
    post("Janet", "tiktok", 2),
    post("blushme", "facebook", 3),
  ]);
  assert.deepEqual(groups.map((group) => group.key), ["blushme", "janet", "orion xo"]);
  assert.deepEqual(groups.map((group) => group.competitor), ["blushme", "Janet", "orion xo"]);
});

test("P10 names differing only by case or whitespace merge, and the label is cleaned", () => {
  const groups = groupPostsByCompetitor([
    post("Kiki  beauty", "tiktok", 1),
    post(" kiki beauty ", "facebook", 2),
    post("KIKI BEAUTY", "instagram", 3),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].competitor, "Kiki beauty");
  assert.equal(groups[0].count, 3);
});

test("P10 the incoming (newest-first) order inside a group is never changed", () => {
  const groups = groupPostsByCompetitor([
    post("Janet", "tiktok", "newest"),
    post("Janet", "tiktok", "middle"),
    post("Janet", "tiktok", "oldest"),
  ]);
  assert.deepEqual(groups[0].ads.map((entry) => entry.id), ["newest", "middle", "oldest"]);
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
