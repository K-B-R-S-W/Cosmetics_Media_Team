/**
 * P13 — Presenter & Talent leaderboard, ranked by ACCOUNT (not by face).
 *
 * There is no face-recognition provider, so the board ranks the accounts we track
 * from public data: every competitor name, with our own page (competitors.is_own)
 * flagged. One row per (account, platform) is aggregated here; the UI only formats it.
 *
 * All maths lives here so it can be unit-tested without React or a database:
 *   * reels in the last 30 days and in total;
 *   * median and average views / likes / comments / shares (NULL never counts as 0);
 *   * engagement per view and per follower (only when both are known);
 *   * the latest followers per platform and the change since the previous snapshot;
 *   * posts per week over the last 30 days (over the observed window, never over 0 days);
 *   * the top reel by views, as a link.
 *
 * Ranking rules: the chosen metric decides the order; equal values share a rank
 * ("1, 1, 3"); an account whose value is unknown sorts last and keeps rank "--".
 */

import { growthMetric } from "./growthMetric.js";

export const LEADERBOARD_METRICS = [
  { key: "followers", label: "Followers", numeric: true },
  { key: "medianViews", label: "Median views", numeric: true },
  { key: "avgLikes", label: "Avg likes", numeric: true },
  { key: "avgComments", label: "Avg comments", numeric: true },
  { key: "avgShares", label: "Avg shares", numeric: true },
  { key: "engagementPerView", label: "Engagement", numeric: true },
  { key: "followerGrowth", label: "Follower growth", numeric: true },
  { key: "reels", label: "Reels", numeric: true },
  { key: "postsPerWeek", label: "Posts per week", numeric: true },
];

/** "1 platform" / "3 platforms" — never "1 platforms". */
export function platformCountLabel(count) {
  const value = Math.max(0, Math.trunc(Number(count) || 0));
  return `${value} platform${value === 1 ? "" : "s"}`;
}

/**
 * Followers and subscribers are different units. YouTube's snapshot column is
 * `followers` but the public count is subscribers, so every label follows the
 * selected chip.
 */
export function leaderboardMetricLabel(metricKey, platform = "all") {
  const base = LEADERBOARD_METRICS.find((entry) => entry.key === metricKey) || LEADERBOARD_METRICS[0];
  if (metricKey === "followers") {
    if (platform === "youtube") return "Subscribers";
    if (platform === "all") return "Audience (followers + subscribers)";
    return "Followers";
  }
  if (metricKey === "followerGrowth") {
    if (platform === "youtube") return "Subscriber growth";
    if (platform === "all") return "Audience growth";
    return "Follower growth";
  }
  return base.label;
}

export function leaderboardMetricHint(metricKey, platform = "all", statsWindow = "all") {  const scope = statsWindow === "30d" ? "last 30 days" : "all tracked posts";
  if (metricKey === "followers") {
    if (platform === "youtube") return "Subscribers, from the last profile snapshot";
    if (platform === "all") {
      return "Followers on Instagram, TikTok and Facebook plus YouTube subscribers, from the last profile snapshots";
    }
    return "Followers, from the last profile snapshot";
  }
  if (metricKey === "followerGrowth") {
    if (platform === "youtube") return "Subscribers now minus the previous snapshot";
    if (platform === "all") return "Audience now minus the previous snapshot";
    return "Followers now minus the previous snapshot";
  }
  const hints = {
    medianViews: statsWindow === "30d"
      ? "Typical post, last 30 days, ignores viral outliers"
      : "Typical post, ignores viral outliers",
    avgLikes: `Average likes per post, ${scope}`,
    avgComments: `Average comments per post, ${scope}`,
    avgShares: `Average shares per post, ${scope}`,
    engagementPerView: `(likes + comments + shares) / views, ${scope}`,
    reels: "Posts in the last 30 days",
    postsPerWeek: "Posts per week, last 30 days (observed window)",
  };
  return hints[metricKey] || "";
}

/** Short table headers (the long unit label lives in the dropdown and panel). */
export function leaderboardColumnLabel(metricKey, platform = "all") {
  if (metricKey === "followers") {
    if (platform === "youtube") return "Subscribers";
    if (platform === "all") return "Audience";
    return "Followers";
  }
  if (metricKey === "followerGrowth") return "Growth";
  const base = LEADERBOARD_METRICS.find((entry) => entry.key === metricKey) || LEADERBOARD_METRICS[0];
  return base.label;
}

export const PLATFORMS = ["instagram", "tiktok", "facebook", "youtube"];
export const PLATFORM_LABELS = {
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  youtube: "YouTube",
};
export const WINDOW_DAYS = 30;
export const DAY_MS = 24 * 3600 * 1000;

/** A count as a number, or null (missing, negative or non-numeric is unknown). */
export function knownCount(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}

/** A signed number (follower growth), or null. Negatives are real values. */
export function finiteNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Metrics where a negative value is meaningful and must be ranked, not hidden. */
const SIGNED_METRICS = new Set(["followerGrowth"]);

function metricValueFor(row, metric) {
  return SIGNED_METRICS.has(metric) ? finiteNumber(row?.[metric]) : knownCount(row?.[metric]);
}

function knownList(values) {
  return (values || []).map(knownCount).filter((value) => value !== null);
}

/** Mean of the known values, or null when there are none (never 0 for "unknown"). */
export function mean(values) {
  const list = knownList(values);
  if (!list.length) return null;
  return list.reduce((total, value) => total + value, 0) / list.length;
}

/** Median of the known values (the mean of the middle two for an even count), or null. */
export function median(values) {
  const list = knownList(values).sort((a, b) => a - b);
  if (!list.length) return null;
  const middle = Math.floor(list.length / 2);
  return list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
}

export function round(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** A post's age in days from its posted time (falls back to the post date). */
export function postAgeDays(post, now) {
  const raw = post?.posted_at || post?.post_date;
  if (!raw) return null;
  const time = new Date(raw).getTime();
  if (Number.isNaN(time)) return null;
  return (now - time) / DAY_MS;
}

/**
 * Aggregate one account+platform.
 *
 * @param {Array} posts   competitor_posts rows for this account+platform
 * @param {object} options  { now, windowDays, followers, previousFollowers }
 */
export function summariseGroup(posts = [], { now = Date.now(), windowDays = WINDOW_DAYS, followers = null, previousFollowers = null, statsWindow = "all" } = {}) {
  const cutoff = windowDays * DAY_MS;
  const inWindow = posts.filter((post) => {
    const age = postAgeDays(post, now);
    // A post with no date cannot be placed in the last 30 days, so it is not counted there.
    return age !== null && age >= 0 && age * DAY_MS <= cutoff;
  });
  // The stats window the operator picked. The default is the historical behaviour: medians,
  // averages and engagement over every tracked post. "30d" limits them to the same window
  // the reels headline uses.
  const statsPosts = statsWindow === "30d" ? inWindow : posts;
  // W7: a photo/carousel has no views. Counting its likes + comments keeps an
  // image-heavy account from being treated as having no measurable posts. Video
  // keeps the raw view count, so reel metrics are unchanged.
  const metricOf = (post) => growthMetric(post);
  const views = knownList(statsPosts.map(metricOf));
  const likes = knownList(statsPosts.map((post) => post.likes));
  const comments = knownList(statsPosts.map((post) => post.comments));
  const shares = knownList(statsPosts.map((post) => post.shares));
  const saves = knownList(statsPosts.map((post) => post.saves));

  const totalViews = views.length ? views.reduce((total, value) => total + value, 0) : null;
  const totalEngagement = likes.length || comments.length || shares.length
    ? (likes.reduce((t, v) => t + v, 0) + comments.reduce((t, v) => t + v, 0) + shares.reduce((t, v) => t + v, 0))
    : null;

  // Per view: numerator and denominator must cover the same posts. A post whose
  // views are unknown contributes neither views nor engagement, otherwise a
  // 5,000-like post with no view count would inflate the ratio.
  const postsWithViews = statsPosts.filter((post) => knownCount(post.views) !== null);
  const engagementWithViews = postsWithViews.reduce((total, post) => (
    total
    + (knownCount(post.likes) ?? 0)
    + (knownCount(post.comments) ?? 0)
    + (knownCount(post.shares) ?? 0)
  ), 0);
  const hasEngagementWithViews = postsWithViews.some((post) =>
    [post.likes, post.comments, post.shares].some((value) => knownCount(value) !== null));
  const engagementPerView = totalViews && hasEngagementWithViews
    ? engagementWithViews / totalViews
    : null;
  const followerCount = knownCount(followers);
  const engagementPerFollower = followerCount && totalEngagement !== null ? totalEngagement / followerCount : null;

  // The observed window: from the oldest post in the last 30 days (or the first post) to
  // now, so a 3-day-old account is not credited with a month of posting.
  // Only posts INSIDE the window can widen it; an old post does not.
  const agesInWindow = posts
    .map((post) => postAgeDays(post, now))
    .filter((age) => age !== null && age >= 0 && age <= windowDays);
  const windowDaysObserved = agesInWindow.length ? Math.max(Math.max(...agesInWindow), 1) : 0;
  const postsPerWeek = windowDaysObserved > 0 ? (inWindow.length / windowDaysObserved) * 7 : null;

  const followerPrevious = knownCount(previousFollowers);
  const best = [...statsPosts]
    .filter((post) => knownCount(post.views) !== null && post.post_url)
    .sort((a, b) => knownCount(b.views) - knownCount(a.views))[0] || null;

  return {
    // P15: the headline "Reels" is what the account posted in the last 30 days; the
    // scrape cap made the old total look identical (25) for every account.
    reels: inWindow.length,
    reels30d: inWindow.length,
    reelsTotal: posts.length,
    medianViews: median(statsPosts.map((post) => post.views)),
    avgViews: mean(statsPosts.map((post) => post.views)),
    medianLikes: median(statsPosts.map((post) => post.likes)),
    avgLikes: mean(statsPosts.map((post) => post.likes)),
    avgComments: mean(statsPosts.map((post) => post.comments)),
    avgShares: mean(statsPosts.map((post) => post.shares)),
    totalSaves: saves.length ? saves.reduce((t, v) => t + v, 0) : null,
    engagementPerView,
    engagementPerFollower,
    followers: followerCount,
    followersPrevious: followerPrevious,
    followerGrowth: followerCount !== null && followerPrevious !== null ? followerCount - followerPrevious : null,
    postsPerWeek: round(postsPerWeek, 2),
    observedDays: round(windowDaysObserved, 1),
    n: statsPosts.length,
    lowSample: statsPosts.length < 5,
    topReel: best ? { url: best.post_url, views: knownCount(best.views), platform: platformOf(best) } : null,
    topReels: [...statsPosts]
      .filter((post) => post.post_url)
      .sort((a, b) => (knownCount(b.views) ?? -1) - (knownCount(a.views) ?? -1))
      .slice(0, 3)
      .map((post) => ({ url: post.post_url, views: knownCount(post.views), caption: post.caption || null, platform: platformOf(post) })),
  };
}

function platformOf(post) {
  const platform = String(post?.platform || "").toLowerCase();
  return PLATFORMS.includes(platform) ? platform : null;
}

/**
 * The stat subset the expanded panel and the window switch read. It is computed for one
 * window at a time, so the row can carry "all tracked posts" and "last 30 days" side by
 * side without the UI recomputing anything.
 */
export function statsSnapshot(summary = {}) {
  const n = Number.isFinite(Number(summary.n)) ? Number(summary.n) : 0;
  return {
    medianViews: summary.medianViews ?? null,
    avgViews: summary.avgViews ?? null,
    medianLikes: summary.medianLikes ?? null,
    avgLikes: summary.avgLikes ?? null,
    avgComments: summary.avgComments ?? null,
    avgShares: summary.avgShares ?? null,
    engagementPerView: summary.engagementPerView ?? null,
    engagementPerFollower: summary.engagementPerFollower ?? null,
    postsPerWeek: summary.postsPerWeek ?? null,
    observedDays: summary.observedDays ?? null,
    topReels: summary.topReels || [],
    n,
    lowSample: typeof summary.lowSample === "boolean" ? summary.lowSample : n < 5,
  };
}

/**
 * Profile snapshots -> the latest followers and the previous one, per platform.
 * `snapshots` must already be the rows for one competitor, in any order.
 */
export function followerLookup(snapshots = []) {
  // One account can have several tracked profile rows on the same platform (a wrong or old
  // handle next to the real one). Latest and previous must come from ONE series, otherwise
  // two different accounts' counts get subtracted from each other (272 vs 130.6K -> -130K).
  const seriesByKey = new Map();
  for (const row of snapshots) {
    const platform = String(row.platform || "").toLowerCase();
    if (!PLATFORMS.includes(platform)) continue;
    const time = new Date(row.captured_at).getTime();
    if (Number.isNaN(time)) continue;
    const key = `${platform}::${row.competitor_id ?? ""}`;
    const series = seriesByKey.get(key) || { platform, active: row.competitor_active !== false, rows: [] };
    series.rows.push({ time, followers: knownCount(row.followers) });
    seriesByKey.set(key, series);
  }
  const out = new Map();
  for (const { platform, active, rows } of seriesByKey.values()) {
    const known = rows.sort((a, b) => b.time - a.time).filter((row) => row.followers !== null);
    const candidate = { latest: known[0]?.followers ?? null, previous: known[1]?.followers ?? null, active };
    // Several series on one platform: a profile we still track beats a switched-off one;
    // between equals the larger audience is the real account.
    const current = out.get(platform);
    const better = !current
      || (candidate.active && !current.active)
      || (candidate.active === current.active && (candidate.latest ?? -1) > (current.latest ?? -1));
    if (better) out.set(platform, candidate);
  }
  for (const [platform, value] of out) out.set(platform, { latest: value.latest, previous: value.previous });
  return out;
}

/**
 * Build the ranked board.
 *
 * @param {Array} posts        competitor_posts rows (account, platform, counts, dates, url)
 * @param {Array} competitors  competitors rows (name, is_own)
 * @param {Array} snapshots    competitor_profile_snapshots rows with competitor_id
 * @param {object} options     { metric, platform, now }
 */
export function buildLeaderboard(posts = [], competitors = [], snapshots = [], { metric = "followers", platform = "all", now = Date.now(), scope = null } = {}) {
  // `scope` is the shared competitor rule (lib/competitorScope.js). A brand that is not
  // visible is dropped; a visible but non-direct brand is listed as reference only and
  // never takes a rank. No scope = the old behaviour.
  const shown = (name) => !scope || !scope.isHidden(name);
  const ownByName = new Map();
  const idToName = new Map();
  const activeById = new Map();
  const snapshotsByCompetitor = new Map();
  for (const row of competitors || []) {
    const name = String(row.name || "").trim();
    if (!name) continue;
    idToName.set(String(row.id), name);
    activeById.set(String(row.id), row.is_active !== false);
    if (row.is_own) ownByName.set(name.toLowerCase(), true);
  }
  for (const row of snapshots || []) {
    const name = idToName.get(String(row.competitor_id)) || String(row.competitor_name || "").trim();
    if (!name || !shown(name)) continue;
    const list = snapshotsByCompetitor.get(name) || [];
    list.push({ ...row, competitor_active: activeById.get(String(row.competitor_id)) ?? true });
    snapshotsByCompetitor.set(name, list);
  }

  const groups = new Map();
  for (const post of posts || []) {
    const account = String(post.competitor_name || "").trim();
    const postPlatform = String(post.platform || "").toLowerCase();
    if (!account || !PLATFORMS.includes(postPlatform) || !shown(account)) continue;
    if (platform !== "all" && postPlatform !== platform) continue;
    const key = `${account}::${postPlatform}`;
    if (!groups.has(key)) groups.set(key, { account, platform: postPlatform, posts: [] });
    groups.get(key).posts.push(post);
  }

  const platformRows = [];
  for (const { account, platform: groupPlatform, posts: groupPosts } of groups.values()) {
    const lookup = followerLookup(snapshotsByCompetitor.get(account) || []);
    const followers = lookup.get(groupPlatform) || { latest: null, previous: null };
    const base = summariseGroup(groupPosts, {
      now,
      followers: followers.latest,
      previousFollowers: followers.previous,
    });
    // P16: both windows travel with the row, so the "Stats" switch is instant and the
    // numbers never have to be fetched again (and never silently change).
    const thirty = summariseGroup(groupPosts, {
      now,
      followers: followers.latest,
      previousFollowers: followers.previous,
      statsWindow: "30d",
    });
    platformRows.push({
      account,
      platform: groupPlatform,
      platformLabel: PLATFORM_LABELS[groupPlatform] || groupPlatform,
      isOwn: ownByName.get(account.toLowerCase()) === true,
      referenceOnly: scope ? scope.isReferenceOnly(account) : false,
      // Kept for the "All" aggregation, so medians are recomputed over real posts.
      postsForAggregate: groupPosts,
      ...base,
      stats30d: statsSnapshot(thirty),
    });
  }

  // P15: under "All" the board is one row per ACCOUNT. Followers, reels and growth are the
  // sum of the known platform values; medians and engagement use every post of the account,
  // so a missing platform contributes nothing instead of dragging a median to zero.
  const profilePlatformsByAccount = new Map();
  for (const [account, snapshotsForAccount] of snapshotsByCompetitor) {
    const lookup = followerLookup(snapshotsForAccount);
    profilePlatformsByAccount.set(account.toLowerCase(), new Set(lookup.keys()));
  }
  const rows = platform === "all"
    ? aggregateByAccount(platformRows, { now, profilePlatformsByAccount })
    : platformRows;

  const metricDef = LEADERBOARD_METRICS.find((entry) => entry.key === metric) || LEADERBOARD_METRICS[0];
  // P15: a metric nobody has yet (followers before the first profile snapshot) must not
  // rank the whole board "--". Median views is always available from the posts.
  const usableMetric = defaultMetricFor(rows, metricDef.key);
  const ranked = rankRows(rows, usableMetric.key, platform);

  return {
    metric: usableMetric.key,
    requestedMetric: metricDef.key,
    metricLabel: usableMetric.label,
    metricNotice: usableMetric.notice || null,
    platform,
    rows: ranked,
    total: ranked.length,
    accounts: new Set(ranked.map((row) => row.account.toLowerCase())).size,
  };
}

/** Sum of the known values, or null when none is known (never 0 for "unknown"). */
function sumKnown(values) {
  const list = (values || []).filter((value) => value !== null && value !== undefined && Number.isFinite(Number(value))).map(Number);
  return list.length ? list.reduce((total, value) => total + value, 0) : null;
}

/**
 * Collapse per-platform rows into ONE row per account (the "All" filter).
 *
 * The numbers that add up are summed from the known platform values; the distributions
 * (medians, averages, engagement) are NOT averaged across platforms, they are recomputed
 * over the account's posts by the caller. `platforms` keeps the per-platform rows so the
 * expanded panel can offer tabs without another request.
 */
export function aggregateByAccount(platformRows = [], { now = Date.now(), profilePlatformsByAccount = new Map() } = {}) {
  const byAccount = new Map();
  for (const row of platformRows || []) {
    const key = row.account.toLowerCase();
    if (!byAccount.has(key)) byAccount.set(key, []);
    byAccount.get(key).push(row);
  }
  const out = [];
  for (const [accountKey, list] of byAccount) {
    const first = list[0];
    const followers = sumKnown(list.map((row) => row.followers));
    const followersPrevious = sumKnown(list.map((row) => row.followersPrevious));
    // A platform the account has posts or a profile for but no follower snapshot
    // must be visible as missing, never silently counted as zero.
    const expectedPlatforms = new Set(list.map((row) => row.platform));
    for (const platform of profilePlatformsByAccount.get(accountKey) || []) {
      expectedPlatforms.add(platform);
    }
    const knownPlatforms = new Set(
      list.filter((row) => knownCount(row.followers) !== null).map((row) => row.platform),
    );
    const followersMissingPlatforms = [...expectedPlatforms].filter((platform) => !knownPlatforms.has(platform));
    const totalPosts = list.reduce((total, row) => total + (row.postsForAggregate || []).length, 0);
    // Weighted aggregates: re-sum the per-platform totals only when the caller gave us the
    // raw post lists (the API does); otherwise fall back to null rather than a fake mean.
    const posts = list.flatMap((row) => row.postsForAggregate || []);
    const summary = posts.length ? summariseGroup(posts, { now, followers, previousFollowers: followersPrevious }) : {};
    const summary30 = posts.length ? summariseGroup(posts, { now, followers, previousFollowers: followersPrevious, statsWindow: "30d" }) : null;
    // The expanded panel gets the REAL platform rows (account, reels, top reels, both
    // windows), not a stripped summary: the old shape dropped `account`, which is why the
    // "All" row showed no tabs and no chips.
    const platforms = list.map(({ postsForAggregate, ...rest }) => ({
      ...rest,
      platformLabel: PLATFORM_LABELS[rest.platform] || rest.platformLabel,
    }));
    out.push({
      ...first,
      platform: "all",
      platformLabel: "All platforms",
      platforms,
      followers,
      followersPrevious,
      followersPlatformsKnown: [...expectedPlatforms].filter((platform) => knownPlatforms.has(platform)).length,
      followersMissingPlatforms,
      followerGrowth: sumKnown(list.map((row) => row.followerGrowth)),
      reels: list.reduce((total, row) => total + (row.reels || 0), 0),
      reels30d: list.reduce((total, row) => total + (row.reels30d || 0), 0),
      reelsTotal: list.reduce((total, row) => total + (row.reelsTotal || 0), 0),
      medianViews: summary.medianViews ?? median(list.map((row) => row.medianViews)),
      avgViews: summary.avgViews ?? mean(list.map((row) => row.avgViews)),
      medianLikes: summary.medianLikes ?? median(list.map((row) => row.medianLikes)),
      avgLikes: summary.avgLikes ?? mean(list.map((row) => row.avgLikes)),
      avgComments: summary.avgComments ?? mean(list.map((row) => row.avgComments)),
      avgShares: summary.avgShares ?? mean(list.map((row) => row.avgShares)),
      engagementPerView: summary.engagementPerView ?? null,
      engagementPerFollower: summary.engagementPerFollower ?? mean(list.map((row) => row.engagementPerFollower)),
      postsPerWeek: summary.postsPerWeek ?? null,
      observedDays: summary.observedDays ?? null,
      n: summary.n ?? null,
      lowSample: summary.lowSample ?? (posts.length > 0 ? posts.length < 5 : null),
      topReels: posts.length
        ? summary.topReels
        : list.flatMap((row) => (row.topReels || []).map((reel) => ({ ...reel, platform: reel.platform || row.platform })))
          .sort((a, b) => (b.views ?? -1) - (a.views ?? -1))
          .slice(0, 3),
      stats30d: summary30 ? statsSnapshot(summary30) : fallbackStats30(list),
      totalPostsForAggregate: totalPosts,
      aggregated: true,
    });
  }
  return out;
}

/** Last-30-days stats when the caller only supplied pre-computed platform rows. */
function fallbackStats30(list = []) {
  const stats = list.map((row) => row.stats30d).filter(Boolean);
  if (!stats.length) return null;
  const n = stats.reduce((total, entry) => total + (Number(entry.n) || 0), 0);
  return {
    medianViews: median(stats.map((entry) => entry.medianViews)),
    avgViews: mean(stats.map((entry) => entry.avgViews)),
    medianLikes: median(stats.map((entry) => entry.medianLikes)),
    avgLikes: mean(stats.map((entry) => entry.avgLikes)),
    avgComments: mean(stats.map((entry) => entry.avgComments)),
    avgShares: mean(stats.map((entry) => entry.avgShares)),
    engagementPerView: null,
    engagementPerFollower: mean(stats.map((entry) => entry.engagementPerFollower)),
    postsPerWeek: null,
    observedDays: null,
    topReels: list
      .flatMap((row) => (row.stats30d?.topReels || row.topReels || []).map((reel) => ({ ...reel, platform: reel.platform || row.platform })))
      .sort((a, b) => (b.views ?? -1) - (a.views ?? -1))
      .slice(0, 3),
    n,
    lowSample: n < 5,
  };
}

/**
 * The metric a board can actually rank.
 *
 * "Mostly unknown" means fewer than half the rows have a value. Then Median views is used
 * (always derivable from the posts) and a one-line notice tells the operator why, instead
 * of a table of "--".
 */
export function defaultMetricFor(rows = [], metric = "followers") {
  const def = LEADERBOARD_METRICS.find((entry) => entry.key === metric) || LEADERBOARD_METRICS[0];
  const known = (rows || []).filter((row) => row && row[def.key] !== null && row[def.key] !== undefined && Number.isFinite(Number(row[def.key]))).length;
  const total = (rows || []).length;
  const mostlyUnknown = total > 0 && known * 2 < total;
  if (!mostlyUnknown) return { ...def, mostlyUnknown: false, notice: null };
  const fallback = LEADERBOARD_METRICS.find((entry) => entry.key === "medianViews");
  return {
    ...fallback,
    requestedKey: def.key,
    mostlyUnknown: true,
    notice: `${def.label} not captured yet. Run Scan Trends to fill.`,
  };
}
/**
 * The rows a platform chip ranks.
 *
 * The API's "all" response is one row per ACCOUNT, with the per-platform rows nested in
 * `row.platforms`. Filtering those top-level rows by `row.platform === platform` finds
 * nothing, which is why every chip used to show the empty state. This unwraps the nested
 * rows for the chip (and still accepts an already-flat list of platform rows).
 */
export function rowsForPlatform(rows = [], platform = "all") {
  const list = rows || [];
  if (platform === "all") return list;
  const scoped = [];
  for (const row of list) {
    if (!row) continue;
    if (row.platform === platform) {
      scoped.push(row);
      continue;
    }
    for (const entry of row.platforms || []) {
      if (entry && entry.platform === platform) scoped.push(entry);
    }
  }
  return scoped;
}

/** Post-based metrics that follow the "Stats" window. Followers, growth and reels do not. */
export const WINDOWED_METRICS = ["medianViews", "avgViews", "avgLikes", "avgComments", "avgShares", "engagementPerView", "engagementPerFollower", "postsPerWeek"];

/**
 * The row with its post-based numbers swapped for the pre-computed last-30-days ones, so the
 * list order, the row value and the "Show all" columns follow the "Stats" switch exactly like
 * the expanded panel does. "all" returns the row untouched.
 */
export function rowForStatsWindow(row, statsWindow = "all") {
  if (statsWindow !== "30d" || !row?.stats30d) return row;
  const merged = { ...row };
  for (const key of WINDOWED_METRICS) {
    if (key in row.stats30d) merged[key] = row.stats30d[key];
  }
  return merged;
}

/**
 * Order ready rows by one metric and assign ranks. The SAME function serves the server
 * build and the "Rank by" selector, so the two can never disagree.
 */
export function rankRows(rows = [], metric = "followers", platform = "all", statsWindow = "all") {
  const filtered = rowsForPlatform(rows, platform).map((row) => rowForStatsWindow(row, statsWindow));
  const withValue = filtered.map((row) => ({ row, value: metricValueFor(row, metric) }));
  // Reference-only (non-direct) rows are listed after the ranked ones with no rank, so they
  // never push a real competitor down.
  const reference = withValue
    .filter((entry) => entry.row.referenceOnly === true && entry.value !== null)
    .sort((a, b) => b.value - a.value || a.row.account.localeCompare(b.row.account));
  const known = withValue
    .filter((entry) => entry.value !== null && entry.row.referenceOnly !== true)
    .sort((a, b) => b.value - a.value || a.row.account.localeCompare(b.row.account));
  const unknown = withValue
    .filter((entry) => entry.value === null)
    .sort((a, b) => a.row.account.localeCompare(b.row.account));

  let previousValue = null;
  let previousRank = 0;
  const ranked = known.map((entry, index) => {
    const rank = previousValue !== null && entry.value === previousValue ? previousRank : index + 1;
    previousValue = entry.value;
    previousRank = rank;
    return { ...entry.row, rank, rankValue: entry.value };
  });
  for (const entry of reference) ranked.push({ ...entry.row, rank: null, rankValue: entry.value });
  for (const entry of unknown) ranked.push({ ...entry.row, rank: null, rankValue: null });
  return ranked;
}
/** "100 -> 1.0M" and "1,000,000" share this compact form; signed values keep their sign. */
export function formatCompact(value) {
  const number = finiteNumber(value);
  if (number === null) return "--";
  const sign = number < 0 ? "-" : "";
  const magnitude = Math.abs(number);
  if (magnitude >= 1_000_000) return `${sign}${round(magnitude / 1_000_000, 1).toLocaleString("en-US", { maximumFractionDigits: 1 })}M`;
  if (magnitude >= 1_000) return `${sign}${round(magnitude / 1_000, 1).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
  return `${sign}${magnitude.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

/** "1.2%" / "3.4%" or "--" for a 0-1 ratio. */
export function formatRate(ratio, digits = 2) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return "--";
  return `${round(ratio * 100, digits).toFixed(digits)}%`;
}

// --------------------------------------------------------------- P16 table ---

/** The gap between two leaderboard columns; also used to size the scroll container. */
export const LEADERBOARD_COLUMN_GAP = 12;

/**
 * How many ranked accounts the card lists before "Show all" becomes necessary. The list
 * scrolls inside its card, so every normal board (tens of accounts) shows in full with no
 * button; the dialog only appears as a safeguard for an unusually large board.
 */
export const LEADERBOARD_VISIBLE_ROWS = 50;

/** The card's visible slice and the "Show all" decision, from the SAME limit. */
export function leaderboardVisibleRows(rows = [], limit = LEADERBOARD_VISIBLE_ROWS) {
  return { visible: rows.slice(0, limit), hasMore: rows.length > limit };
}

/**
 * The one definition of the "All ranked accounts" columns. The header and every row read
 * this list, so a label can never appear twice and the two can never drift apart.
 * `metricKey` is the metric a fixed column already displays; `active` marks the column the
 * board is currently ranked by.
 */
export const LEADERBOARD_TABLE_COLUMNS = [
  { key: "rank", label: "Rank", width: "30px", numeric: true },
  { key: "account", label: "Account", width: "minmax(120px, 1.6fr)", numeric: false },
  { key: "platform", label: "Platform", width: "100px", numeric: false },
  { key: "reels", label: "Reels 30d", width: "68px", numeric: true, metricKey: "reels" },
  { key: "medianViews", label: "Median views", width: "88px", numeric: true, metricKey: "medianViews" },
  { key: "avgLikes", label: "Avg likes", width: "70px", numeric: true, metricKey: "avgLikes" },
  { key: "engagementPerView", label: "Engagement", width: "86px", numeric: true, metricKey: "engagementPerView" },
  { key: "followers", label: "Followers", width: "74px", numeric: true, metricKey: "followers" },
  { key: "followerGrowth", label: "Growth", width: "64px", numeric: true, metricKey: "followerGrowth" },
];

/**
 * The columns for the selected metric. A metric that already has a fixed column keeps that
 * column (it is only highlighted); a metric that does not (avg comments, avg shares, posts
 * per week) is inserted ONCE after Platforms.
 */
export function buildLeaderboardColumns(metricKey = "followers", platform = "all") {
  const metric = LEADERBOARD_METRICS.find((entry) => entry.key === metricKey) || LEADERBOARD_METRICS[0];
  const columns = LEADERBOARD_TABLE_COLUMNS.map((column) => ({
    ...column,
    label: column.metricKey === "followers" || column.metricKey === "followerGrowth"
      ? leaderboardColumnLabel(column.metricKey, platform)
      : column.label,
    active: column.metricKey === metric.key,
  }));
  if (columns.some((column) => column.metricKey === metric.key)) return columns;
  const platformIndex = columns.findIndex((column) => column.key === "platform");
  columns.splice(platformIndex + 1, 0, {
    key: "selected",
    label: metric.key === "followers" || metric.key === "followerGrowth"
      ? leaderboardColumnLabel(metric.key, platform)
      : metric.label,
    width: "112px",
    numeric: true,
    metricKey: metric.key,
    active: true,
    extra: true,
  });
  return columns;
}

/** The grid's minimum width, so the modal scrolls horizontally instead of overlapping. */
export function leaderboardTableMinWidth(columns = []) {
  const fixed = columns.reduce(
    (total, column) => total + (column.key === "account" ? 120 : Number.parseFloat(column.width) || 0),
    0,
  );
  return Math.round(fixed + LEADERBOARD_COLUMN_GAP * Math.max(0, columns.length - 1));
}
