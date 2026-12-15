/**
 * P20 — the Social KPI "Compare with competitors" view model.
 *
 * Ranking rule: ranks are computed among the VISIBLE rows only (after the platform
 * filter), always by followers/ subscribers descending and with missing values last.
 * The display sort is independent, so "sort by Engagement" re-orders the rows without
 * changing anybody's rank.
 */

import { PLATFORM_LABELS, knownCount } from "./leaderboard.js";
import { kpiColumnValues, rowMetric } from "./socialKpi.js";

export const COMPARE_PLATFORMS = ["instagram", "tiktok", "facebook", "youtube"];

export const COMPARE_SORT_OPTIONS = [
  { key: "account", label: "Account" },
  { key: "platform", label: "Platform" },
  { key: "followers", label: "Followers" },
  { key: "subscribers", label: "Subscribers" },
  { key: "change", label: "Change" },
  { key: "cadence", label: "Posts/week vs target" },
  { key: "engagement", label: "Engagement" },
];

const SORT_ALIASES = {
  followers: "followers",
  subscribers: "subscribers",
  monthEnd: "value",
  value: "value",
  change: "change",
  cadence: "cadence",
  perWeek: "cadence",
  format: "format",
  engagement: "engagement",
  account: "account",
  platform: "platform",
};

export function normalizeCompareSort(value) {
  return SORT_ALIASES[String(value ?? "").trim()] || "followers";
}

export function compareHeaderState(key, sortKey, sortDir = "desc") {
  const active = normalizeCompareSort(sortKey) === key;
  const direction = active ? (sortDir === "asc" ? "asc" : "desc") : null;
  const ariaSort = !active ? "none" : direction === "asc" ? "ascending" : "descending";
  return { active, direction, ariaSort };
}

/** The value that applies to this row's own platform (followers OR subscribers). */
export function compareMetricValue(row) {
  return kpiColumnValues(row)[rowMetric(row)];
}

/** The number a sort key compares; null when the row has no reading in that column. */
export function compareSortValue(row, key) {
  const sortKey = normalizeCompareSort(key);
  if (sortKey === "followers") return kpiColumnValues(row).followers;
  if (sortKey === "subscribers") return kpiColumnValues(row).subscribers;
  if (sortKey === "value") return knownCount(row?.monthEndValue);
  if (sortKey === "change") return knownCount(row?.change);
  if (sortKey === "cadence") {
    const value = Number(row?.cadence?.perWeek);
    return Number.isFinite(value) ? value : null;
  }
  if (sortKey === "format") {
    const mix = row?.cadence?.mix || {};
    const total = ["reel", "carousel", "photo", "other"].reduce(
      (sum, part) => sum + (knownCount(mix[part]) ?? 0), 0,
    );
    return total;
  }
  if (sortKey === "engagement") return knownCount(row?.engagement);
  return null;
}

/** "R3 · C1 · P0" — reels, carousels, photos; "—" when the month has no posts. */
export function formatMixLabel(mix = {}) {
  const total = ["reel", "carousel", "photo", "other"].reduce(
    (sum, part) => sum + (knownCount(mix[part]) ?? 0), 0,
  );
  if (!total) return "—";
  return `R${knownCount(mix.reel) ?? 0} · C${knownCount(mix.carousel) ?? 0} · P${knownCount(mix.photo) ?? 0}`;
}

export function comparePlatforms(rows = []) {
  const present = new Set((rows || []).map((row) => String(row?.platform || "").toLowerCase()).filter(Boolean));
  const ordered = COMPARE_PLATFORMS.filter((platform) => present.has(platform));
  for (const platform of present) {
    if (!ordered.includes(platform)) ordered.push(platform);
  }
  return ordered;
}

function compareStrings(a, b) {
  const left = String(a ?? "").toLowerCase();
  const right = String(b ?? "").toLowerCase();
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareNumbers(a, b, direction) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (a === b) return 0;
  return direction === "asc" ? a - b : b - a;
}

/**
 * Filter, rank and sort. Every returned row gets `rank`, `isOwn`, `platformLabel` and
 * `mixLabel`, so the table never recomputes a ranking itself.
 */
export function rankCompareRows(rows = [], {
  platform = "all",
  sortKey = "followers",
  sortDir = "desc",
} = {}) {
  const wanted = String(platform || "all").toLowerCase();
  // A platform with no scraped post for ANY account this month is not being tracked, so its
  // "0 posts" would be a false zero. The table shows "not tracked" instead.
  const postsByPlatform = new Map();
  for (const row of rows || []) {
    const key = String(row?.platform || "").toLowerCase();
    postsByPlatform.set(key, (postsByPlatform.get(key) || 0) + (Number(row?.cadence?.posts) || 0));
  }
  const visible = (rows || []).filter((row) => {
    if (wanted === "all") return true;
    return String(row?.platform || "").toLowerCase() === wanted;
  });

  // A Non-direct ("reference only") account is listed but never takes a rank, so it
  // cannot push a real competitor down. Its rank cell is empty.
  const byMetric = [...visible].filter((row) => row?.referenceOnly !== true).sort((a, b) => {
    const result = compareNumbers(compareMetricValue(a), compareMetricValue(b), "desc");
    return result || compareStrings(a?.account, b?.account) || compareStrings(a?.platform, b?.platform);
  });
  const ranks = new Map(byMetric.map((row, index) => [row, index + 1]));

  const key = normalizeCompareSort(sortKey);
  const direction = sortDir === "asc" ? "asc" : "desc";
  const sorted = [...visible].sort((a, b) => {
    let result;
    if (key === "account") result = compareStrings(a?.account, b?.account);
    else if (key === "platform") result = compareStrings(a?.platform, b?.platform);
    else result = compareNumbers(compareSortValue(a, key), compareSortValue(b, key), direction);
    if (direction === "desc" && (key === "account" || key === "platform")) result = -result;
    return result || compareStrings(a?.account, b?.account) || compareStrings(a?.platform, b?.platform);
  });

  return sorted.map((row) => ({
    ...row,
    rank: ranks.get(row) ?? null,
    isOwn: row?.isOwn === true,
    referenceOnly: row?.referenceOnly === true,
    platformLabel: row?.platformLabel || PLATFORM_LABELS[row?.platform] || row?.platform,
    mixLabel: formatMixLabel(row?.cadence?.mix),
    postsTracked: (postsByPlatform.get(String(row?.platform || "").toLowerCase()) || 0) > 0,
  }));
}

/** One bar-chart group per platform, brands sorted by followers (nulls last). */
export function compareBarsByPlatform(rows = []) {
  const groups = new Map();
  for (const row of rows || []) {
    const platform = String(row?.platform || "").toLowerCase();
    if (!platform) continue;
    if (!groups.has(platform)) groups.set(platform, []);
    groups.get(platform).push(row);
  }
  return comparePlatforms(rows).map((platform) => {
    const bars = [...(groups.get(platform) || [])].sort(
      (a, b) => compareNumbers(knownCount(a?.monthEndValue), knownCount(b?.monthEndValue), "desc"),
    );
    // The scale comes from counted accounts only; a reference-only giant must not squash the rest.
    const scaleBars = bars.some((bar) => bar?.referenceOnly !== true)
      ? bars.filter((bar) => bar?.referenceOnly !== true)
      : bars;
    const max = Math.max(1, ...scaleBars.map((bar) => knownCount(bar?.monthEndValue) ?? 0));
    const metric = bars.find((bar) => bar?.metric)?.metric
      || (platform === "youtube" ? "subscribers" : "followers");
    return {
      platform,
      label: PLATFORM_LABELS[platform] || platform,
      metric,
      max,
      bars: bars.map((bar) => ({
        account: bar.account,
        isOwn: bar.isOwn === true,
        referenceOnly: bar.referenceOnly === true,
        value: knownCount(bar?.monthEndValue),
        percent: Math.max(0, Math.min(100, ((knownCount(bar?.monthEndValue) ?? 0) / max) * 100)),
      })),
    };
  });
}
