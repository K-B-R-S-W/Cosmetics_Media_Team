import test from "node:test";
import assert from "node:assert/strict";

import {
  buildLeaderboard,
  followerLookup,
  formatCompact,
  formatRate,
  mean,
  median,
  summariseGroup,
} from "../src/lib/leaderboard.js";

const NOW = new Date("2026-11-10T00:00:00Z").getTime();
const daysAgo = (days) => new Date(NOW - days * 24 * 3600 * 1000).toISOString();
const post = (account, platform, extra = {}) => ({
  competitor_name: account,
  platform,
  posted_at: daysAgo(10),
  post_url: `https://example.com/${account}/${Math.random().toString(36).slice(2)}`,
  views: 1000,
  likes: 100,
  comments: 10,
  shares: 5,
  ...extra,
});

test("P13 median survives an outlier", () => {
  assert.equal(median([100, 200, 300]), 200);
  assert.equal(median([100, 200, 300, 1_000_000]), 250);
  assert.equal(median([10]), 10);
});

test("P13 mean and median ignore NULL instead of counting it as 0", () => {
  assert.equal(mean([100, null, 300]), 200);
  assert.equal(median([100, null, 300]), 200);
  assert.equal(mean([null, null]), null);
  assert.equal(median([null]), null);
  assert.equal(mean([0, 0]), 0);
});

test("P13 per-follower engagement is unknown when followers are missing", () => {
  const summary = summariseGroup([post("a", "tiktok"), post("a", "tiktok")], { now: NOW, followers: null });
  assert.equal(summary.engagementPerFollower, null);
  const known = summariseGroup([post("a", "tiktok")], { now: NOW, followers: 1000 });
  assert.equal(known.engagementPerFollower, 0.115); // (100 + 10 + 5) / 1000
});

test("P13 per-view engagement uses the sums, not an average of ratios", () => {
  const summary = summariseGroup([
    post("a", "tiktok", { views: 10, likes: 1, comments: 0, shares: 0 }),
    post("a", "tiktok", { views: 1000, likes: 100, comments: 0, shares: 0 }),
  ], { now: NOW });
  assert.equal(summary.engagementPerView, 101 / 1010);
});

test("P13 ties share a rank and unknowns sort last with no rank", () => {
  const posts = [
    post("alpha", "tiktok", { views: 5000 }),
    post("beta", "tiktok", { views: 5000 }),
    post("gamma", "tiktok", { views: null }),
    post("delta", "tiktok", { views: 9000 }),
  ];
  const board = buildLeaderboard(posts, [], [], { metric: "medianViews", now: NOW });
  assert.deepEqual(board.rows.map((row) => [row.account, row.rank]), [
    ["delta", 1],
    ["alpha", 2],
    ["beta", 2],
    ["gamma", null],
  ]);
  assert.equal(board.rows[3].rankValue, null);
});

test("P13 the platform filter narrows the board and 'all' keeps every platform", () => {
  const posts = [
    post("alpha", "tiktok"),
    post("alpha", "instagram"),
    post("beta", "facebook"),
  ];
  assert.equal(buildLeaderboard(posts, [], [], { now: NOW }).rows.length, 3);
  const onlyInstagram = buildLeaderboard(posts, [], [], { platform: "instagram", now: NOW });
  assert.deepEqual(onlyInstagram.rows.map((row) => row.account), ["alpha"]);
  assert.equal(onlyInstagram.accounts, 1);
});

test("P13 our own account is flagged, and snapshots give followers + growth", () => {
  const competitors = [{ id: "c1", name: "Cosmetics.lk", is_own: true }, { id: "c2", name: "Janet", is_own: false }];
  const snapshots = [
    { competitor_id: "c1", platform: "tiktok", captured_at: daysAgo(10), followers: 9000 },
    { competitor_id: "c1", platform: "tiktok", captured_at: daysAgo(3), followers: 12000 },
    { competitor_id: "c2", platform: "tiktok", captured_at: daysAgo(2), followers: 50000 },
  ];
  const posts = [post("Cosmetics.lk", "tiktok"), post("Janet", "tiktok")];
  const board = buildLeaderboard(posts, competitors, snapshots, { metric: "followers", now: NOW });
  assert.equal(board.rows[0].account, "Janet");
  assert.equal(board.rows[0].rank, 1);
  assert.equal(board.rows[1].account, "Cosmetics.lk");
  assert.equal(board.rows[1].isOwn, true);
  assert.equal(board.rows[1].followers, 12000);
  assert.equal(board.rows[1].followerGrowth, 3000);
  // Janet has only one snapshot: no previous value, so no invented growth.
  assert.equal(board.rows[0].followerGrowth, null);
});

test("P13 follower lookup keeps the newest known value per platform", () => {
  const lookup = followerLookup([
    { platform: "instagram", captured_at: daysAgo(5), followers: 100 },
    { platform: "instagram", captured_at: daysAgo(1), followers: 180 },
    { platform: "instagram", captured_at: daysAgo(2), followers: null },
    { platform: "mastodon", captured_at: daysAgo(1), followers: 5 },
  ]);
  assert.deepEqual(lookup.get("instagram"), { latest: 180, previous: 100 });
  assert.equal(lookup.has("mastodon"), false);
});

test("P13 reels count 30 days and in total, and posts per week uses the observed window", () => {
  const posts = [
    post("a", "tiktok", { posted_at: daysAgo(2) }),
    post("a", "tiktok", { posted_at: daysAgo(9) }),
    post("a", "tiktok", { posted_at: daysAgo(45) }),
  ];
  const summary = summariseGroup(posts, { now: NOW });
  assert.equal(summary.reels, 3);
  assert.equal(summary.reels30d, 2);
  // Observed window = 9 days, so 2 posts/week, not 2 posts over a full month.
  assert.equal(summary.postsPerWeek, Math.round((2 / 9) * 7 * 100) / 100);
});

test("P13 the top reel is the most viewed one with a link", () => {
  const posts = [
    post("a", "tiktok", { views: 100, post_url: "https://t/1" }),
    post("a", "tiktok", { views: 9000, post_url: "https://t/3" }),
    post("a", "tiktok", { views: 500, post_url: "https://t/2" }),
  ];
  const summary = summariseGroup(posts, { now: NOW });
  assert.equal(summary.topReel.url, "https://t/3");
  assert.deepEqual(summary.topReels.map((reel) => reel.views), [9000, 500, 100]);
});

test("P13 an account with no known value ranks last for every metric", () => {
  const posts = [post("ghost", "tiktok", { views: null, likes: null, comments: null, shares: null, posted_at: null })];
  for (const metric of ["medianViews", "avgLikes", "engagementPerView", "postsPerWeek"]) {
    const board = buildLeaderboard(posts, [], [], { metric, now: NOW });
    assert.equal(board.rows[0].rank, null);
    assert.equal(board.rows[0].rankValue, null);
  }
});

test("P13 compact formatting for the growth strings", () => {
  assert.equal(formatCompact(100), "100");
  assert.equal(formatCompact(1_000_000), "1M");
  assert.equal(formatCompact(999_900), "999.9K");
  assert.equal(formatCompact(null), "--");
  assert.equal(formatRate(0.034), "3.40%");
  assert.equal(formatRate(null), "--");
});
