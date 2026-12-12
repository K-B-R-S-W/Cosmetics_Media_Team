import test from "node:test";
import assert from "node:assert/strict";

import {
  aggregateByAccount,
  buildLeaderboard,
  buildLeaderboardColumns,
  defaultMetricFor,
  followerLookup,
  formatCompact,
  formatRate,
  leaderboardTableMinWidth,
  leaderboardVisibleRows,
  leaderboardMetricLabel,
  leaderboardColumnLabel,
  platformCountLabel,
  LEADERBOARD_VISIBLE_ROWS,
  mean,
  median,
  rankRows,
  rowForStatsWindow,
  rowsForPlatform,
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

test("P15 the platform filter narrows the board and 'all' gives ONE row per account", () => {
  const posts = [
    post("alpha", "tiktok"),
    post("alpha", "instagram"),
    post("beta", "facebook"),
  ];
  // Accounts: alpha (2 platforms) and beta -> 2 rows, not 3.
  assert.equal(buildLeaderboard(posts, [], [], { now: NOW }).rows.length, 2);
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
  // P15: "reels" is the 30-day count; the total moved to reelsTotal.
  assert.equal(summary.reels, 2);
  assert.equal(summary.reelsTotal, 3);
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

// ------------------------------------------------------------------- P15 ---

test("P15 NULL stays unknown: avg comments/shares are not 0", () => {
  const posts = [
    { competitor_name: "angel beauty", platform: "tiktok", posted_at: daysAgo(3), likes: 40, comments: null, shares: null, views: 1000 },
    { competitor_name: "angel beauty", platform: "tiktok", posted_at: daysAgo(5), likes: 60, comments: null, shares: null, views: 2000 },
  ];
  const summary = summariseGroup(posts, { now: NOW });
  assert.equal(summary.avgComments, null);
  assert.equal(summary.avgShares, null);
  assert.equal(summary.avgLikes, 50);
  // The formatter the card uses prints "--" for null, never "0".
  assert.equal(mean([null, null]), null);
});

test("P15 a metric nobody has falls back to median views, with a notice", () => {
  const rows = [
    { account: "a", platform: "tiktok", followers: null, medianViews: 900 },
    { account: "b", platform: "tiktok", followers: null, medianViews: 400 },
    { account: "c", platform: "tiktok", followers: null, medianViews: 100 },
  ];
  const chosen = defaultMetricFor(rows, "followers");
  assert.equal(chosen.key, "medianViews");
  assert.equal(chosen.mostlyUnknown, true);
  assert.equal(chosen.notice, "Followers not captured yet. Run Scan Trends to fill.");
  // Half or more known is fine: the chosen metric stays.
  const half = defaultMetricFor([{ followers: 10 }, { followers: null }], "followers");
  assert.equal(half.key, "followers");
  assert.equal(half.mostlyUnknown, false);
  assert.equal(half.notice, null);
});

test("P15 buildLeaderboard records the requested and the usable metric", () => {
  const posts = [post("a", "tiktok", { views: 500 }), post("b", "tiktok", { views: 900 })];
  const board = buildLeaderboard(posts, [], [], { metric: "followers", now: NOW });
  assert.equal(board.requestedMetric, "followers");
  assert.equal(board.metric, "medianViews");
  assert.ok(board.metricNotice.includes("Followers not captured yet"));
  // Every row still has a real rank once the fallback is used.
  assert.deepEqual(board.rows.map((row) => row.rank), [1, 2]);
});

test("P15 the headline reels count is the last 30 days, the total is kept separately", () => {
  const posts = [
    post("a", "instagram", { posted_at: daysAgo(2) }),
    post("a", "instagram", { posted_at: daysAgo(20) }),
    post("a", "instagram", { posted_at: daysAgo(40) }),
    post("a", "instagram", { posted_at: daysAgo(90) }),
  ];
  const row = buildLeaderboard(posts, [], [], { platform: "instagram", now: NOW }).rows[0];
  assert.equal(row.reels, 2);
  assert.equal(row.reelsTotal, 4);
});

test("P15 account aggregation sums the known platforms and ignores the missing one", () => {
  const platformRows = [
    {
      account: "Janet", platform: "tiktok", platformLabel: "TikTok", followers: 1000, followersPrevious: 900,
      followerGrowth: 100, reels: 4, reels30d: 4, reelsTotal: 20, medianViews: 5000, avgLikes: 100,
      avgComments: null, avgShares: null, engagementPerView: 0.02, postsForAggregate: [post("Janet", "tiktok", { posted_at: daysAgo(1), views: 5000 })],
    },
    {
      account: "Janet", platform: "instagram", platformLabel: "Instagram", followers: 500, followersPrevious: 400,
      followerGrowth: 100, reels: 2, reels30d: 2, reelsTotal: 10, medianViews: 1000, avgLikes: 20,
      avgComments: null, avgShares: null, engagementPerView: 0.01, postsForAggregate: [post("Janet", "instagram", { posted_at: daysAgo(2), views: 1000 })],
    },
  ];
  const [row] = aggregateByAccount(platformRows, { now: NOW });
  assert.equal(row.followers, 1500, "the missing platforms contribute nothing");
  assert.equal(row.followerGrowth, 200);
  assert.equal(row.reels, 6);
  assert.equal(row.reelsTotal, 30);
  assert.equal(row.platform, "all");
  assert.deepEqual(row.platforms.map((entry) => entry.platform), ["tiktok", "instagram"]);
  // The median comes from the raw posts of BOTH platforms: median(1000, 5000) = 3000,
  // which a median of the two per-platform medians (median(5000, 1000)) would not give either.
  assert.equal(row.medianViews, 3000);
});

test("P15 an account with no follower data anywhere keeps followers unknown", () => {
  const [row] = aggregateByAccount([
    { account: "x", platform: "tiktok", followers: null, followersPrevious: null, followerGrowth: null, reels: 1, postsForAggregate: [] },
  ], { now: NOW });
  assert.equal(row.followers, null);
  assert.equal(row.followerGrowth, null);
});
// ------------------------------------------------------------------- P16 ---

test("P16 topReels carry their own platform through account aggregation", () => {
  const tiktokPost = post("Janet", "tiktok", { posted_at: daysAgo(2), views: 9000, post_url: "https://t/1" });
  const instagramPost = post("Janet", "instagram", { posted_at: daysAgo(3), views: 30000, post_url: "https://i/1" });
  const [row] = aggregateByAccount([
    { account: "Janet", platform: "tiktok", followers: 1, postsForAggregate: [tiktokPost] },
    { account: "Janet", platform: "instagram", followers: 1, postsForAggregate: [instagramPost] },
  ], { now: NOW });
  assert.deepEqual(row.topReels.map((reel) => reel.platform), ["instagram", "tiktok"]);
  assert.deepEqual(row.topReels.map((reel) => reel.views), [30000, 9000]);
  // A per-platform row's own reels keep the platform too.
  const platformRow = buildLeaderboard([tiktokPost, instagramPost], [], [], { platform: "tiktok", now: NOW }).rows[0];
  assert.deepEqual(platformRow.topReels.map((reel) => reel.platform), ["tiktok"]);
});

test("P16 the real platform rows survive aggregation for tabs and chips", () => {
  const rowFor = (platform, followers) => {
    const posts = [post("Janet", platform)];
    return {
      account: "Janet", platform, platformLabel: { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook" }[platform], followers,
      postsForAggregate: posts,
      ...summariseGroup(posts, { now: NOW, followers }),
      stats30d: { n: posts.length, lowSample: posts.length < 5 },
    };
  };
  const [row] = aggregateByAccount([
    rowFor("tiktok", 1000),
    rowFor("instagram", 500),
    rowFor("facebook", 200),
  ], { now: NOW });
  assert.deepEqual(row.platforms.map((entry) => entry.platform), ["tiktok", "instagram", "facebook"]);
  assert.equal(row.platforms.length, 3);
  // Every sibling still knows its account (the old shape dropped it, so no tab matched).
  assert.ok(row.platforms.every((entry) => entry.account === "Janet"));
  assert.ok(row.platforms.every((entry) => Array.isArray(entry.topReels)));
  assert.ok(row.platforms.every((entry) => entry.stats30d));
  assert.equal(row.platforms[0].postsForAggregate, undefined);
});

// ------------------------------------------------------------------- P40 ---

test("P40 rowsForPlatform unwraps the nested rows the API aggregates", () => {
  const rowFor = (account, platform, followers) => {
    const posts = [post(account, platform, { posted_at: daysAgo(2), views: 1000 })];
    return {
      account,
      platform,
      platformLabel: { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook" }[platform],
      followers,
      postsForAggregate: posts,
      ...summariseGroup(posts, { now: NOW, followers }),
    };
  };
  const accounts = aggregateByAccount([
    rowFor("Janet", "tiktok", 1000),
    rowFor("Janet", "instagram", 500),
    rowFor("Beta", "facebook", 900),
    rowFor("Beta", "instagram", 1500),
    rowFor("Gamma", "tiktok", 200),
    rowFor("Gamma", "instagram", null),
  ], { now: NOW });
  // A row with no platforms is still an account row, but it belongs to no platform chip.
  accounts.push({ account: "No platforms", platform: "all", platformLabel: "All platforms", platforms: [], followers: 50 });

  assert.equal(rowsForPlatform(accounts, "all").length, 4);
  assert.deepEqual(rowsForPlatform(accounts, "facebook").map((row) => row.account), ["Beta"]);
  // The Instagram rows are the REAL nested rows (with their own followers/platformLabel),
  // not the top-level account rows whose platform is "all".
  assert.deepEqual(
    rowsForPlatform(accounts, "instagram").map((row) => [row.account, row.platform, row.followers]),
    [["Janet", "instagram", 500], ["Beta", "instagram", 1500], ["Gamma", "instagram", null]],
  );
  assert.deepEqual(
    rowsForPlatform(accounts, "instagram").map((row) => row.platformLabel),
    ["Instagram", "Instagram", "Instagram"],
  );
  assert.deepEqual(rowsForPlatform(accounts, "youtube"), []);
  for (const platform of ["instagram", "tiktok", "facebook", "youtube"]) {
    assert.ok(!rowsForPlatform(accounts, platform).some((row) => row.account === "No platforms"));
  }

  // Already-flat platform rows keep working without being unwrapped twice.
  const flat = [{ account: "Flat", platform: "youtube", followers: 7 }];
  assert.deepEqual(rowsForPlatform(flat, "youtube").map((row) => row.account), ["Flat"]);
  assert.deepEqual(rowsForPlatform(flat, "instagram"), []);
});

test("P40 rankRows ranks one platform's nested rows, unknowns last", () => {
  const rowFor = (account, platform, followers) => {
    const posts = [post(account, platform, { posted_at: daysAgo(2), views: 1000 })];
    return {
      account,
      platform,
      platformLabel: "Instagram",
      followers,
      postsForAggregate: posts,
      ...summariseGroup(posts, { now: NOW, followers }),
    };
  };
  const accounts = aggregateByAccount([
    rowFor("Janet", "instagram", 500),
    rowFor("Beta", "instagram", 1500),
    rowFor("Gamma", "instagram", null),
    rowFor("Beta", "tiktok", 900),
  ], { now: NOW });

  assert.deepEqual(
    rankRows(accounts, "followers", "instagram").map((row) => [row.account, row.platform, row.rank]),
    [["Beta", "instagram", 1], ["Janet", "instagram", 2], ["Gamma", "instagram", null]],
  );
  assert.deepEqual(
    rankRows(accounts, "followers", "tiktok").map((row) => [row.account, row.platform, row.rank]),
    [["Beta", "tiktok", 1]],
  );
  // "all" still ranks the account rows themselves.
  assert.deepEqual(
    rankRows(accounts, "followers", "all").map((row) => row.platform),
    ["all", "all", "all"],
  );
});

test("P16 the selected metric is never a duplicate column", () => {
  const metrics = ["followers", "medianViews", "avgLikes", "avgComments", "avgShares", "engagementPerView", "followerGrowth", "reels", "postsPerWeek"];
  for (const metric of metrics) {
    const columns = buildLeaderboardColumns(metric);
    assert.equal(columns.filter((column) => column.metricKey === metric).length, 1, `${metric} must appear once`);
    assert.equal(columns.filter((column) => column.active).length, 1, `${metric} highlights exactly one column`);
    assert.equal(columns.filter((column) => column.label === "Median views").length, 1);
  }
  // Fixed columns are highlighted in place, not re-added.
  const fixed = buildLeaderboardColumns("medianViews");
  assert.equal(fixed.find((column) => column.key === "medianViews").active, true);
  assert.equal(fixed.filter((column) => column.label === "Median views").length, 1);
  // A metric with no fixed column is inserted once, right after Platforms.
  const extra = buildLeaderboardColumns("avgComments");
  const platformIndex = extra.findIndex((column) => column.key === "platform");
  assert.equal(extra[platformIndex + 1].metricKey, "avgComments");
  assert.equal(extra[platformIndex + 1].extra, true);
  assert.equal(extra.filter((column) => column.label === "Avg comments").length, 1);
  assert.ok(leaderboardTableMinWidth(extra) >= 900);
});

test("P16 the stats window switch changes the numbers without touching the default", () => {
  const posts = [
    post("a", "tiktok", { posted_at: daysAgo(5), views: 1000, likes: 100 }),
    post("a", "tiktok", { posted_at: daysAgo(60), views: 100000, likes: 10000 }),
  ];
  const all = summariseGroup(posts, { now: NOW });
  const thirty = summariseGroup(posts, { now: NOW, statsWindow: "30d" });
  // Default (historical) behaviour: every tracked post.
  assert.equal(all.medianViews, 50500);
  assert.equal(all.avgLikes, 5050);
  // The 30-day window only sees the recent post.
  assert.equal(thirty.medianViews, 1000);
  assert.equal(thirty.avgLikes, 100);
  // The API rows carry both, so the UI never recomputes them.
  const row = buildLeaderboard(posts, [], [], { now: NOW }).rows[0];
  assert.equal(row.medianViews, 50500);
  assert.equal(row.stats30d.medianViews, 1000);
  assert.equal(row.stats30d.avgLikes, 100);
});

test("P34 the card lists up to 50 rows and only then offers Show all", () => {
  assert.equal(LEADERBOARD_VISIBLE_ROWS, 50);
  const rows = (count) => Array.from({ length: count }, (_, index) => ({ account: `account ${index}` }));

  const huge = leaderboardVisibleRows(rows(55));
  assert.equal(huge.visible.length, 50);
  assert.equal(huge.hasMore, true);

  // 17 accounts are all listed, with no Show all button.
  const many = leaderboardVisibleRows(rows(17));
  assert.equal(many.visible.length, 17);
  assert.equal(many.hasMore, false);

  const exact = leaderboardVisibleRows(rows(50));
  assert.equal(exact.visible.length, 50);
  assert.equal(exact.hasMore, false);

  const twelve = leaderboardVisibleRows(rows(12));
  assert.equal(twelve.visible.length, 12);
  assert.equal(twelve.hasMore, false);

  const few = leaderboardVisibleRows(rows(5));
  assert.equal(few.visible.length, 5);
  assert.equal(few.hasMore, false);
});

test("P16 n posts is reported and a small sample is flagged", () => {
  const twoPosts = [post("a", "tiktok"), post("a", "tiktok")];
  const summary = summariseGroup(twoPosts, { now: NOW });
  assert.equal(summary.n, 2);
  assert.equal(summary.lowSample, true);

  const fivePosts = Array.from({ length: 5 }, () => post("a", "tiktok"));
  const enough = summariseGroup(fivePosts, { now: NOW });
  assert.equal(enough.n, 5);
  assert.equal(enough.lowSample, false);

  // The 30-day window can be low-sample even when the account has plenty of old posts.
  const mixed = [
    post("a", "tiktok", { posted_at: daysAgo(2) }),
    post("a", "tiktok", { posted_at: daysAgo(40) }),
    post("a", "tiktok", { posted_at: daysAgo(50) }),
    post("a", "tiktok", { posted_at: daysAgo(60) }),
    post("a", "tiktok", { posted_at: daysAgo(70) }),
  ];
  const windowed = summariseGroup(mixed, { now: NOW, statsWindow: "30d" });
  assert.equal(windowed.n, 1);
  assert.equal(windowed.lowSample, true);
});

// ------------------------------------------------------------------- B2/B3/B4 ---

test("B2 aggregate growth sums per-platform growth, not the follower totals", () => {
  const [row] = aggregateByAccount([
    {
      account: "Janet", platform: "instagram", followers: 50000, followersPrevious: null,
      followerGrowth: null, postsForAggregate: [],
    },
    {
      account: "Janet", platform: "tiktok", followers: 1200, followersPrevious: 1000,
      followerGrowth: 200, postsForAggregate: [],
    },
  ]);
  assert.equal(row.followers, 51200);
  assert.equal(row.followerGrowth, 200, "one snapshot is not 50,000 of growth");
});

test("B3 signed follower growth ranks gainers, flat, losers, then unknown", () => {
  const rows = [
    { account: "Loss", platform: "all", followerGrowth: -1200 },
    { account: "Flat", platform: "all", followerGrowth: 0 },
    { account: "Gain", platform: "all", followerGrowth: 500 },
    { account: "Unknown", platform: "all", followerGrowth: null },
  ];
  assert.deepEqual(
    rankRows(rows, "followerGrowth").map((row) => [row.account, row.rank, row.rankValue]),
    [["Gain", 1, 500], ["Flat", 2, 0], ["Loss", 3, -1200], ["Unknown", null, null]],
  );
  assert.equal(formatCompact(-1200), "-1.2K");
  assert.equal(formatCompact(-1_200_000), "-1.2M");
});

test("B4 engagement per view only counts posts with a known view count", () => {
  const summary = summariseGroup([
    { competitor_name: "a", platform: "tiktok", posted_at: daysAgo(1), views: 1000, likes: 10 },
    { competitor_name: "a", platform: "tiktok", posted_at: daysAgo(1), views: null, likes: 5000 },
  ], { now: NOW });
  assert.equal(summary.engagementPerView, 0.01);
});

// ------------------------------------------------------------------- R2-11 ---

test("R2-11 platform counts are pluralised, never '1 platforms'", () => {
  assert.equal(platformCountLabel(0), "0 platforms");
  assert.equal(platformCountLabel(1), "1 platform");
  assert.equal(platformCountLabel(3), "3 platforms");
});

test("R2-11 follower labels switch to subscribers on the YouTube chip", () => {
  assert.equal(leaderboardMetricLabel("followers", "youtube"), "Subscribers");
  assert.equal(leaderboardMetricLabel("followerGrowth", "youtube"), "Subscriber growth");
  assert.equal(leaderboardMetricLabel("followers", "instagram"), "Followers");
  assert.equal(leaderboardMetricLabel("followerGrowth", "instagram"), "Follower growth");
  assert.equal(leaderboardMetricLabel("followers", "all"), "Audience (followers + subscribers)");
  assert.equal(leaderboardMetricLabel("followerGrowth", "all"), "Audience growth");
  assert.equal(leaderboardColumnLabel("followers", "youtube"), "Subscribers");
  assert.equal(leaderboardColumnLabel("followers", "all"), "Audience");
  assert.equal(leaderboardColumnLabel("followers", "tiktok"), "Followers");
  assert.equal(leaderboardColumnLabel("followerGrowth", "youtube"), "Growth");
});

test("R2-11 a missing platform is reported, not counted as zero audience", () => {
  const [row] = aggregateByAccount([
    {
      account: "A", platform: "instagram", followers: 1000, followersPrevious: 900,
      followerGrowth: 100, postsForAggregate: [],
    },
    {
      account: "A", platform: "youtube", followers: null, followersPrevious: null,
      followerGrowth: null, postsForAggregate: [],
    },
  ], {
    now: NOW,
    profilePlatformsByAccount: new Map([["a", new Set(["instagram", "youtube", "tiktok"])]]),
  });

  assert.equal(row.followers, 1000, "unknown platforms do not add zero or a guessed value");
  assert.equal(row.followersPlatformsKnown, 1);
  assert.deepEqual([...row.followersMissingPlatforms].sort(), ["tiktok", "youtube"]);
});

test("Stats window: 30d re-ranks by the last-30-days value, all keeps the all-time value", () => {
  const rows = [
    { account: "A", platform: "all", medianViews: 100, stats30d: { medianViews: 10 } },
    { account: "B", platform: "all", medianViews: 50, stats30d: { medianViews: 40 } },
  ];
  assert.deepEqual(rankRows(rows, "medianViews", "all", "all").map((r) => r.account), ["A", "B"]);
  const recent = rankRows(rows, "medianViews", "all", "30d");
  assert.deepEqual(recent.map((r) => r.account), ["B", "A"]);
  assert.equal(recent[0].rankValue, 40);
});

test("Stats window leaves followers and reels alone and tolerates rows without stats30d", () => {
  const row = { account: "A", followers: 900, reels: 7, medianViews: 5, stats30d: { medianViews: 9 } };
  const merged = rowForStatsWindow(row, "30d");
  assert.equal(merged.followers, 900);
  assert.equal(merged.reels, 7);
  assert.equal(merged.medianViews, 9);
  const bare = { account: "B", medianViews: 3 };
  assert.equal(rowForStatsWindow(bare, "30d"), bare);
});

test("followerLookup never subtracts one account's count from a duplicate tracked row", () => {
  const rows = [
    { competitor_id: "a", platform: "tiktok", captured_at: "2026-12-12T00:33:00Z", followers: 272 },
    { competitor_id: "a", platform: "tiktok", captured_at: "2026-12-07T00:00:00Z", followers: 272 },
    { competitor_id: "b", platform: "tiktok", captured_at: "2026-12-12T00:33:00Z", followers: 130600 },
    { competitor_id: "b", platform: "tiktok", captured_at: "2026-12-07T00:00:00Z", followers: 130100 },
  ];
  assert.deepEqual(followerLookup(rows).get("tiktok"), { latest: 130600, previous: 130100 });
  // Rows without an id still behave as one series.
  const bare = rows.slice(2).map(({ competitor_id, ...rest }) => rest);
  assert.deepEqual(followerLookup(bare).get("tiktok"), { latest: 130600, previous: 130100 });
});

test("followerLookup prefers a tracked (active) profile over a bigger switched-off one", () => {
  const rows = [
    { competitor_id: "old", competitor_active: false, platform: "instagram", captured_at: "2026-12-12T00:00:00Z", followers: 20256 },
    { competitor_id: "new", competitor_active: true, platform: "instagram", captured_at: "2026-12-12T00:00:00Z", followers: 890 },
    { competitor_id: "new", competitor_active: true, platform: "instagram", captured_at: "2026-12-07T00:00:00Z", followers: 880 },
  ];
  assert.deepEqual(followerLookup(rows).get("instagram"), { latest: 890, previous: 880 });
  const allOff = rows.map((row) => ({ ...row, competitor_active: false }));
  assert.equal(followerLookup(allOff).get("instagram").latest, 20256);
});
