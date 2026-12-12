/**
 * P14 — the Social KPI view: monthly numbers for the deck.
 *
 * Two sources, never mixed silently:
 *   * SCRAPED (public) — month-end followers/subscribers from `competitor_profile_snapshots`
 *     and post counts/views from `competitor_posts`;
 *   * IMPORTED (CSV) — the private numbers no scraper can see, stored in
 *     `kpi_manual_metrics` by the uploader.
 *
 * The posting maths is NOT repeated here: cadence, format mix and boost candidates all go
 * through `lib/leaderboard.js` (`summariseGroup`, `median`, `mean`, `knownCount`), which is
 * the same code the talent board uses.
 */

import { PLATFORMS, PLATFORM_LABELS, knownCount, mean, median, round, summariseGroup } from "./leaderboard.js";

export const SNAPSHOT_METRICS = {
  facebook: "followers",
  instagram: "followers",
  tiktok: "followers",
  youtube: "subscribers",
};

/** The snapshot column holding the audience number. YouTube subscribers share `followers`. */
export const SNAPSHOT_FIELDS = {
  facebook: "followers",
  instagram: "followers",
  tiktok: "followers",
  youtube: "followers",
};

/** The metric a row's single value belongs to: YouTube is subscribers, the rest followers. */
export function rowMetric(row) {
  const platform = String(row?.platform || "").toLowerCase();
  if (platform === "youtube") return "subscribers";
  const metric = String(row?.metric || "").toLowerCase();
  return metric === "subscribers" ? "subscribers" : "followers";
}

/**
 * The two display columns for one row. The data source is the same month-end value;
 * only the column it belongs to changes, so the non-applicable column is NULL ("--").
 */
export function kpiColumnValues(row) {
  const value = knownCount(row?.monthEndValue);
  const metric = rowMetric(row);
  return {
    followers: metric === "followers" ? value : null,
    subscribers: metric === "subscribers" ? value : null,
  };
}

export const IMPORTED_METRICS = [
  "views",
  "reach",
  "viewers",
  "content_interactions",
  "link_clicks",
  "profile_visits",
  "follows",
  "ad_spend",
  "messaging_conversations",
  "ad_reach",
];

/** "2026-11" -> "November 2026". */
export function monthLabel(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ""))) return "--";
  const [year, index] = month.split("-").map(Number);
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[index - 1]} ${year}`;
}

/** The month key of a timestamp ("2026-11-09T10:00Z" -> "2026-11"). */
export function monthOf(value) {
  const raw = String(value || "");
  const match = raw.match(/^(\d{4})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}` : null;
}

/** The month before a key ("2026-01" -> "2025-12"). */
export function previousMonth(month) {
  const match = String(month || "").match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]);
  return index === 1 ? `${year - 1}-12` : `${year}-${String(index - 1).padStart(2, "0")}`;
}

/** Every month between two keys, inclusive, oldest first. */
export function monthRange(from, to) {
  const out = [];
  let cursor = from;
  let guard = 0;
  while (cursor && cursor <= to && guard < 240) {
    out.push(cursor);
    const [year, index] = cursor.split("-").map(Number);
    cursor = index === 12 ? `${year + 1}-01` : `${year}-${String(index + 1).padStart(2, "0")}`;
    guard += 1;
  }
  return out;
}

/**
 * The MONTH-END reading per platform: the newest snapshot of each month, in number
 * order. A snapshot without that number is skipped (so the value is the last KNOWN one
 * inside the month, never a 0).
 */
export function monthEndSeries(snapshots = [], field = "followers") {
  const byMonth = new Map();
  for (const row of snapshots || []) {
    const month = monthOf(row.captured_at ?? row.capturedAt);
    const value = knownCount(row[field]);
    if (!month || value === null) continue;
    const time = new Date(row.captured_at ?? row.capturedAt).getTime();
    if (Number.isNaN(time)) continue;
    const current = byMonth.get(month);
    if (!current || time > current.time) byMonth.set(month, { month, value, time, capturedAt: row.captured_at ?? row.capturedAt });
  }
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Change of each month-end value against the previous month (null for the first one). */
export function monthEndWithChange(snapshots = [], field = "followers") {
  const series = monthEndSeries(snapshots, field);
  return series.map((entry, index) => {
    const previous = index > 0 ? series[index - 1].value : null;
    const change = previous === null ? null : entry.value - previous;
    return {
      ...entry,
      previous,
      change,
      percent: previous ? change / previous : null,
    };
  });
}

/** A reading below this share of the previous one is a "significant" drop (1%). */
export const DROP_SIGNIFICANT_PERCENT = 0.01;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Subscriber-drop detector (YouTube). Pure: works on the profile snapshots of ONE
 * account+platform, no extra table.
 *
 * Compares the newest known reading with the one before it, and with the newest reading
 * at least 7 days older. `dropped` is true on any net decrease against the previous
 * reading; `severity` is "significant" at >= 1% down, "minor" below that, "none" otherwise.
 * Public counts are NET (a lost subscriber offset by a new one shows nothing) and YouTube
 * rounds large channels, so this is a signal, not an unsubscribe count.
 */
export function detectDrop(snapshots = [], { field = "followers", now = Date.now(), sparkPoints = 30 } = {}) {
  const readings = [];
  for (const row of snapshots || []) {
    const value = knownCount(row?.[field]);
    const time = Date.parse(row?.captured_at ?? row?.capturedAt);
    if (value === null || !Number.isFinite(time)) continue;
    readings.push({ time, value, capturedAt: row.captured_at ?? row.capturedAt });
  }
  readings.sort((a, b) => a.time - b.time);
  const empty = { readings: readings.length, latest: null, previous: null, change: null, percent: null, weekChange: null, weekPercent: null, dropped: false, weekDropped: false, severity: "none", stale: true, spark: [] };
  if (!readings.length) return empty;
  const latest = readings[readings.length - 1];
  const previous = readings.length > 1 ? readings[readings.length - 2] : null;
  const weekRef = [...readings].reverse().find((entry) => entry.time <= latest.time - 7 * DAY_MS) || null;
  const change = previous ? latest.value - previous.value : null;
  const percent = previous && previous.value ? change / previous.value : null;
  const weekChange = weekRef ? latest.value - weekRef.value : null;
  const weekPercent = weekRef && weekRef.value ? weekChange / weekRef.value : null;
  const dropped = change !== null && change < 0;
  const severity = !dropped ? "none" : percent !== null && percent <= -DROP_SIGNIFICANT_PERCENT ? "significant" : "minor";
  return {
    readings: readings.length,
    latest: { value: latest.value, capturedAt: latest.capturedAt },
    previous: previous ? { value: previous.value, capturedAt: previous.capturedAt } : null,
    change,
    percent,
    weekChange,
    weekPercent,
    dropped,
    weekDropped: weekChange !== null && weekChange < 0,
    severity,
    // A reading older than 3 days means the daily profile run did not happen.
    stale: now - latest.time > 3 * DAY_MS,
    spark: readings.slice(-sparkPoints).map((entry) => entry.value),
  };
}

/**
 * Forecast vs Actual per account for one month/metric: the scraped month-end actual and the
 * user's typed target, with the gap and the % achieved (null when the target is missing).
 */
export function forecastVsActual({ account, platform, month, actual, target }) {
  const actualValue = knownCount(actual);
  const targetValue = knownCount(target);
  return {
    account,
    platform,
    platformLabel: PLATFORM_LABELS[platform] || platform,
    month,
    actual: actualValue,
    target: targetValue,
    gap: actualValue !== null && targetValue !== null ? actualValue - targetValue : null,
    achieved: actualValue !== null && targetValue ? actualValue / targetValue : null,
  };
}

/**
 * Posting cadence for one account+platform in a month: posts per week against the target
 * range (default 4-5, from the action plan) and the format mix.
 */
export function cadenceFor(posts = [], { month, now = Date.now(), targetPerWeek = 5, minimumPerWeek = 4 } = {}) {
  const inMonth = (posts || []).filter((post) => monthOf(post.posted_at || post.post_date) === month);
  const summary = summariseGroup(inMonth, { now, windowDays: 31 });
  const mix = { reel: 0, carousel: 0, photo: 0, other: 0 };
  for (const post of inMonth) {
    const type = String(post.media_type || "").toLowerCase();
    if (["reel", "video", "short", "stream"].includes(type)) mix.reel += 1;
    else if (type === "carousel" || type === "slideshow" || type === "album") mix.carousel += 1;
    else if (["image", "photo", "picture"].includes(type)) mix.photo += 1;
    else mix.other += 1;
  }
  // A finished month is measured over roughly 4.3 weeks, matching the deck's cadence. The
  // month still in progress is measured over the days that have passed (at least one week),
  // otherwise 3 posts on day 10 would read as 0.7/week.
  const elapsed = monthOf(new Date(now).toISOString()) === month ? new Date(now).getUTCDate() : null;
  const daysCovered = elapsed === null ? 30 : Math.min(30, Math.max(7, elapsed));
  const weeks = daysCovered / 7;
  const perWeek = inMonth.length ? round(inMonth.length / weeks, 1) : 0;
  return {
    month,
    posts: inMonth.length,
    daysCovered,
    perWeek,
    targetPerWeek,
    minimumPerWeek,
    onTarget: perWeek >= minimumPerWeek,
    mix,
    views: summary.avgViews,
  };
}

/**
 * Boost candidates: the strongest posts of the month, ranked by engagement.
 *
 * Engagement is likes + comments + shares (the parts that exist), and posts with no views
 * are still ranked by interactions — a boost decision does not need a view count.
 */
export function boostCandidates(posts = [], { month, limit = 5 } = {}) {
  return (posts || [])
    .filter((post) => monthOf(post.posted_at || post.post_date) === month)
    .map((post) => {
      const likes = knownCount(post.likes);
      const comments = knownCount(post.comments);
      const shares = knownCount(post.shares);
      const views = knownCount(post.views);
      const known = [likes, comments, shares].filter((value) => value !== null);
      const interactions = known.length ? known.reduce((total, value) => total + value, 0) : null;
      return {
        postId: post.id ?? null,
        account: post.competitor_name,
        platform: post.platform,
        url: post.post_url,
        caption: post.caption || null,
        mediaType: post.media_type || null,
        views,
        likes,
        comments,
        shares,
        interactions,
        perView: views && interactions !== null ? interactions / views : null,
      };
    })
    .sort((a, b) => (b.interactions ?? -1) - (a.interactions ?? -1) || (b.perView ?? -1) - (a.perView ?? -1))
    .slice(0, limit);
}

/** Imported rows grouped per account/platform/metric, newest period first. */
export function importedByAccount(rows = []) {
  const map = new Map();
  for (const row of rows || []) {
    const key = `${row.account}::${row.platform}`;
    if (!map.has(key)) map.set(key, { account: row.account, platform: row.platform, metrics: new Map() });
    const entry = map.get(key);
    const metricRows = entry.metrics.get(row.metric) || [];
    metricRows.push(row);
    entry.metrics.set(row.metric, metricRows);
  }
  for (const entry of map.values()) {
    for (const [metric, list] of entry.metrics) {
      entry.metrics.set(metric, [...list].sort((a, b) => String(b.period_start).localeCompare(String(a.period_start))));
    }
  }
  return [...map.values()];
}

/**
 * The whole view model: one row per account+platform with its month-end series, the
 * imported metrics, the cadence and the boost candidates.
 */
/**
 * P17 — the Social KPI accounts come from OUR brands only.
 *
 * `competitors` holds one row per platform+handle, so a brand with an Instagram and a
 * TikTok row would render twice (seen: "angel beauty" x3). This keeps `is_own` rows and
 * deduplicates by lower(name), preserving the first spelling.
 */
export function allAccountsFromCompetitors(competitors = []) {
  const map = new Map();
  for (const row of competitors || []) {
    const name = String(row?.name || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const entry = map.get(key) || { name, isOwn: false };
    if (row?.is_own === true) entry.isOwn = true;
    map.set(key, entry);
  }
  return [...map.values()];
}

export function averageEngagement(posts = []) {
  const rates = [];
  for (const post of posts || []) {
    const views = knownCount(post.views);
    if (views === null || views <= 0) continue;
    let interactions = 0;
    let known = 0;
    for (const key of ["likes", "comments", "shares"]) {
      const value = knownCount(post[key]);
      if (value !== null) {
        interactions += value;
        known += 1;
      }
    }
    if (known) rates.push(interactions / views);
  }
  return rates.length ? mean(rates) : null;
}

export function ownAccountsFromCompetitors(competitors = []) {
  const seen = new Set();
  const accounts = [];
  for (const row of competitors || []) {
    if (row?.is_own !== true) continue;
    const name = String(row.name || "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    accounts.push({ name, isOwn: true });
  }
  return accounts;
}

export function buildSocialKpi({ accounts = [], snapshots = [], posts = [], imported = [], targets = [], month, targetPerWeek = 5, currentMonth = null, now = Date.now() } = {}) {
  const dropNow = now;
  const rows = [];
  for (const account of accounts) {
    for (const platform of PLATFORMS) {
      const field = SNAPSHOT_FIELDS[platform];
      const metric = SNAPSHOT_METRICS[platform];
      const accountSnapshots = (snapshots || []).filter(
        (row) => String(row.competitor_name || row.account || "").toLowerCase() === String(account.name).toLowerCase()
          && String(row.platform || "").toLowerCase() === platform,
      );
      const accountPosts = (posts || []).filter(
        (row) => String(row.competitor_name || "").toLowerCase() === String(account.name).toLowerCase()
          && String(row.platform || "").toLowerCase() === platform,
      );
      const series = monthEndWithChange(accountSnapshots, field);
      const knownSnapshots = accountSnapshots.filter((row) => knownCount(row[field]) !== null);
      const newestKnown = knownSnapshots.reduce((latest, row) => {
        const time = Date.parse(row.captured_at);
        if (!Number.isFinite(time)) return latest;
        return !latest || time > latest.time ? { time, capturedAt: row.captured_at } : latest;
      }, null);
      const lastSnapshotAt = newestKnown?.capturedAt || null;
      const hasSnapshotThisMonth = currentMonth
        ? knownSnapshots.some((row) => monthOf(row.captured_at) === currentMonth)
        : null;
      const endOfMonth = series.find((entry) => entry.month === month) || null;
      const target = (targets || []).find(
        (row) => String(row.account).toLowerCase() === String(account.name).toLowerCase()
          && row.platform === platform
          && monthOf(row.month) === month,
      );
      const importedRows = (imported || []).filter(
        (row) => String(row.account || "").toLowerCase() === String(account.name).toLowerCase()
          && String(row.platform || "").toLowerCase() === platform,
      );
      // A platform the account is not on would otherwise add eleven empty rows to the page.
      const hasAnything = series.length || accountPosts.length || importedRows.length || target;
      if (!hasAnything) continue;
      rows.push({
        account: account.name,
        isOwn: Boolean(account.isOwn),
        platform,
        platformLabel: PLATFORM_LABELS[platform],
        metric,
        series,
        monthEnd: endOfMonth,
        monthEndValue: endOfMonth?.value ?? null,
        lastSnapshotAt,
        hasSnapshotThisMonth,
        change: endOfMonth?.change ?? null,
        changePercent: endOfMonth?.percent ?? null,
        label: "Scraped (public)",
        // YouTube only: daily subscriber reading, drop signal and sparkline points.
        drop: platform === "youtube" ? detectDrop(accountSnapshots, { field, now: dropNow }) : null,
        imported: importedByAccount(importedRows),
        target: forecastVsActual({
          account: account.name,
          platform,
          month,
          actual: endOfMonth?.value ?? null,
          target: target?.target ?? null,
        }),
        cadence: cadenceFor(accountPosts, { month, targetPerWeek }),
        // P20: mean per-post interaction rate for the compare view.
        engagement: averageEngagement(accountPosts),
        boostCandidates: boostCandidates(accountPosts, { month }),
      });
    }
  }
  return rows;
}

/** Aggregate helpers reused by the UI, so it never recomputes a median itself. */
export const socialKpiMath = { median, mean, round };

/**
 * The month-picker list: every month seen so far, oldest first. Selecting an older
 * month must never remove the newer months from the picker.
 */
export function mergeMonthOptions(...lists) {
  const seen = new Set();
  for (const list of lists) {
    const items = Array.isArray(list) ? list : [list];
    for (const key of items) {
      if (/^\d{4}-\d{2}$/.test(String(key || ""))) seen.add(key);
    }
  }
  return [...seen].sort();
}

/** The staggered months the deck compares: the last N months ending at `month`. */
export function recentMonths(month, count = 3) {
  const out = [];
  let cursor = month;
  for (let index = 0; index < count; index += 1) {
    if (!/^\d{4}-\d{2}$/.test(String(cursor || ""))) break;
    out.unshift(cursor);
    cursor = previousMonth(cursor);
  }
  return out;
}
