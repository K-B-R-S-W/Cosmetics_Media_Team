/**
 * P13 — Presenter & Talent leaderboard, ranked by ACCOUNT (not by face).
 *
 * Face++ is gone and presenter identification with it, so the board ranks the accounts we
 * track from public data: every competitor name, with our own page (competitors.is_own)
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
export function summariseGroup(posts = [], { now = Date.now(), windowDays = WINDOW_DAYS, followers = null, previousFollowers = null } = {}) {
  const cutoff = windowDays * DAY_MS;
  const inWindow = posts.filter((post) => {
    const age = postAgeDays(post, now);
    // A post with no date cannot be placed in the last 30 days, so it is not counted there.
    return age !== null && age >= 0 && age * DAY_MS <= cutoff;
  });
  const views = knownList(posts.map((post) => post.views));
  const likes = knownList(posts.map((post) => post.likes));
  const comments = knownList(posts.map((post) => post.comments));
  const shares = knownList(posts.map((post) => post.shares));
  const saves = knownList(posts.map((post) => post.saves));

  const totalViews = views.length ? views.reduce((total, value) => total + value, 0) : null;
  const totalEngagement = likes.length || comments.length || shares.length
    ? (likes.reduce((t, v) => t + v, 0) + comments.reduce((t, v) => t + v, 0) + shares.reduce((t, v) => t + v, 0))
    : null;

  // Per view: the ratio of the sums, so a post without views does not skew it.
  const engagementPerView = totalViews && totalEngagement !== null ? totalEngagement / totalViews : null;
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
  const best = [...posts]
    .filter((post) => knownCount(post.views) !== null && post.post_url)
    .sort((a, b) => knownCount(b.views) - knownCount(a.views))[0] || null;

  return {
    // P15: the headline "Reels" is what the account posted in the last 30 days; the
    // scrape cap made the old total look identical (25) for every account.
    reels: inWindow.length,
    reels30d: inWindow.length,
    reelsTotal: posts.length,
    medianViews: median(posts.map((post) => post.views)),
    avgViews: mean(posts.map((post) => post.views)),
    medianLikes: median(posts.map((post) => post.likes)),
    avgLikes: mean(posts.map((post) => post.likes)),
    avgComments: mean(posts.map((post) => post.comments)),
    avgShares: mean(posts.map((post) => post.shares)),
    totalSaves: saves.length ? saves.reduce((t, v) => t + v, 0) : null,
    engagementPerView,
    engagementPerFollower,
    followers: followerCount,
    followersPrevious: followerPrevious,
    followerGrowth: followerCount !== null && followerPrevious !== null ? followerCount - followerPrevious : null,
    postsPerWeek: round(postsPerWeek, 2),
    observedDays: round(windowDaysObserved, 1),
    topReel: best ? { url: best.post_url, views: knownCount(best.views) } : null,
    topReels: [...posts]
      .filter((post) => post.post_url)
      .sort((a, b) => (knownCount(b.views) ?? -1) - (knownCount(a.views) ?? -1))
      .slice(0, 3)
      .map((post) => ({ url: post.post_url, views: knownCount(post.views), caption: post.caption || null })),
  };
}

/**
 * Profile snapshots -> the latest followers and the previous one, per platform.
 * `snapshots` must already be the rows for one competitor, in any order.
 */
export function followerLookup(snapshots = []) {
  const byPlatform = new Map();
  for (const row of snapshots) {
    const platform = String(row.platform || "").toLowerCase();
    if (!PLATFORMS.includes(platform)) continue;
    const time = new Date(row.captured_at).getTime();
    if (Number.isNaN(time)) continue;
    const list = byPlatform.get(platform) || [];
    list.push({ time, followers: knownCount(row.followers) });
    byPlatform.set(platform, list);
  }
  const out = new Map();
  for (const [platform, rows] of byPlatform) {
    const ordered = rows.sort((a, b) => b.time - a.time);
    const latest = ordered.find((row) => row.followers !== null) || null;
    const previous = ordered.filter((row) => row.followers !== null)[1] || null;
    out.set(platform, { latest: latest?.followers ?? null, previous: previous?.followers ?? null });
  }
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
export function buildLeaderboard(posts = [], competitors = [], snapshots = [], { metric = "followers", platform = "all", now = Date.now(), includeAll = false } = {}) {
  const ownByName = new Map();
  const idToName = new Map();
  const snapshotsByCompetitor = new Map();
  for (const row of competitors || []) {
    const name = String(row.name || "").trim();
    if (!name) continue;
    idToName.set(String(row.id), name);
    if (row.is_own) ownByName.set(name.toLowerCase(), true);
  }
  for (const row of snapshots || []) {
    const name = idToName.get(String(row.competitor_id)) || String(row.competitor_name || "").trim();
    if (!name) continue;
    const list = snapshotsByCompetitor.get(name) || [];
    list.push(row);
    snapshotsByCompetitor.set(name, list);
  }

  const groups = new Map();
  for (const post of posts || []) {
    const account = String(post.competitor_name || "").trim();
    const postPlatform = String(post.platform || "").toLowerCase();
    if (!account || !PLATFORMS.includes(postPlatform)) continue;
    if (platform !== "all" && postPlatform !== platform) continue;
    const key = `${account}::${postPlatform}`;
    if (!groups.has(key)) groups.set(key, { account, platform: postPlatform, posts: [] });
    groups.get(key).posts.push(post);
  }

  const platformRows = [];
  for (const { account, platform: groupPlatform, posts: groupPosts } of groups.values()) {
    const lookup = followerLookup(snapshotsByCompetitor.get(account) || []);
    const followers = lookup.get(groupPlatform) || { latest: null, previous: null };
    platformRows.push({
      account,
      platform: groupPlatform,
      platformLabel: PLATFORM_LABELS[groupPlatform] || groupPlatform,
      isOwn: ownByName.get(account.toLowerCase()) === true,
      // Kept for the "All" aggregation, so medians are recomputed over real posts.
      postsForAggregate: groupPosts,
      ...summariseGroup(groupPosts, {
        now,
        followers: followers.latest,
        previousFollowers: followers.previous,
      }),
    });
  }

  // P15: under "All" the board is one row per ACCOUNT. Followers, reels and growth are the
  // sum of the known platform values; medians and engagement use every post of the account,
  // so a missing platform contributes nothing instead of dragging a median to zero.
  const rows = platform === "all" ? aggregateByAccount(platformRows, { now }) : platformRows;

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
export function aggregateByAccount(platformRows = [], { now = Date.now() } = {}) {
  const byAccount = new Map();
  for (const row of platformRows || []) {
    const key = row.account.toLowerCase();
    if (!byAccount.has(key)) byAccount.set(key, []);
    byAccount.get(key).push(row);
  }
  const out = [];
  for (const list of byAccount.values()) {
    const first = list[0];
    const followers = sumKnown(list.map((row) => row.followers));
    const followersPrevious = sumKnown(list.map((row) => row.followersPrevious));
    const totalPosts = list.reduce((total, row) => total + (row.postsForAggregate || []).length, 0);
    // Weighted aggregates: re-sum the per-platform totals only when the caller gave us the
    // raw post lists (the API does); otherwise fall back to null rather than a fake mean.
    const posts = list.flatMap((row) => row.postsForAggregate || []);
    const summary = posts.length ? summariseGroup(posts, { now, followers, previousFollowers: followersPrevious }) : {};
    out.push({
      ...first,
      platform: "all",
      platformLabel: "All platforms",
      platforms: list.map((row) => ({ platform: row.platform, platformLabel: PLATFORM_LABELS[row.platform] || row.platformLabel, reels: row.reels, reelsTotal: row.reelsTotal, followers: row.followers })),
      followers,
      followersPrevious,
      followerGrowth: followers !== null && followersPrevious !== null ? followers - followersPrevious : sumKnown(list.map((row) => row.followerGrowth)),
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
      topReels: posts.length
        ? summary.topReels
        : list.flatMap((row) => row.topReels || []).sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, 3),
      totalPostsForAggregate: totalPosts,
      aggregated: true,
    });
  }
  return out;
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
 * Order ready rows by one metric and assign ranks. The SAME function serves the server
 * build and the "Rank by" selector, so the two can never disagree.
 */
export function rankRows(rows = [], metric = "followers", platform = "all") {
  const filtered = platform === "all" ? rows : rows.filter((row) => row.platform === platform);
  const withValue = filtered.map((row) => ({ row, value: knownCount(row[metric]) }));
  const known = withValue
    .filter((entry) => entry.value !== null)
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
  for (const entry of unknown) ranked.push({ ...entry.row, rank: null, rankValue: null });
  return ranked;
}
/** "100 -> 1.0M" and "1,000,000" share this compact form. */
export function formatCompact(value) {
  const number = knownCount(value);
  if (number === null) return "--";
  if (number >= 1_000_000) return `${round(number / 1_000_000, 1).toLocaleString("en-US", { maximumFractionDigits: 1 })}M`;
  if (number >= 1_000) return `${round(number / 1_000, 1).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
  return number.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

/** "1.2%" / "3.4%" or "--" for a 0-1 ratio. */
export function formatRate(ratio, digits = 2) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return "--";
  return `${round(ratio * 100, digits).toFixed(digits)}%`;
}
