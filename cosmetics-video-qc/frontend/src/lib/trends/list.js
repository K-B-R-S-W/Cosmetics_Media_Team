/**
 * The shared list/sort/filter logic for Latest Trends.
 *
 * Kept out of the component so a unit test can pin the behaviour the API and the
 * grid must agree on: the same sort order, the same filters, the same dedupe.
 */

import {
  DEFAULT_PLATFORM,
  LOW_RELEVANCE_THRESHOLD,
  PLATFORMS,
  SORT_KEYS,
  VIDEO_ID_SEPARATOR,
} from "./constants.js";

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * The platform of a row. Rows stored before multi-platform Trends have no column
 * value, and a namespaced id ("youtube:abc") names its own platform.
 */
export function platformOf(item) {
  const stored = String(item?.platform || "").toLowerCase();
  if (PLATFORMS.includes(stored)) return stored;
  const id = String(item?.video_id || "");
  const cut = id.indexOf(VIDEO_ID_SEPARATOR);
  if (cut > 0 && PLATFORMS.includes(id.slice(0, cut))) return id.slice(0, cut);
  return DEFAULT_PLATFORM;
}

/** True only for a real score under the threshold; null (not scored) is never low. */
export function isLowRelevance(item) {
  const raw = item?.relevance_score;
  if (raw === null || raw === undefined || raw === "") return false;
  const score = Number(raw);
  return Number.isFinite(score) && score < LOW_RELEVANCE_THRESHOLD;
}

/** Item counts per platform, for the tab badges. */
export function countByPlatform(items) {
  const counts = Object.fromEntries(PLATFORMS.map((id) => [id, 0]));
  for (const item of items || []) counts[platformOf(item)] += 1;
  return counts;
}

/** The value the grid sorts on, with the same fallback the server uses. */
export function sortValue(item, sort) {
  const key = SORT_KEYS.includes(sort) ? sort : "outlier";
  return toNumber(item?.[key]);
}

export function sortItems(items, sort) {
  return [...(items || [])].sort((a, b) => {
    const primary = sortValue(b, sort) - sortValue(a, sort);
    if (primary !== 0) return primary;
    // Deterministic tiebreak so a re-render cannot reshuffle equal rows.
    return toNumber(b?.views) - toNumber(a?.views);
  });
}

/** The filters the Latest tab exposes. `all` / empty means "no condition". */
export function filterItems(
  items,
  {
    language = "all",
    minViews = 0,
    maxAgeDays = 0,
    now = Date.now(),
    platform = "all",
    category = "all",
    region = "both",
    showLowRelevance = true,
  } = {},
) {
  const floor = toNumber(minViews);
  const ageLimitMs = toNumber(maxAgeDays) > 0 ? toNumber(maxAgeDays) * 86_400_000 : 0;
  return (items || []).filter((item) => {
    if (platform && platform !== "all" && platformOf(item) !== platform) return false;
    if (category && category !== "all") {
      const own = String(item?.category || "");
      // "none" is the explicit "Not categorised" bucket.
      if (category === "none" ? own !== "" : own !== category) return false;
    }
    if (region === "lk" || region === "global") {
      if (String(item?.region_tag || "global") !== region) return false;
    }
    if (!showLowRelevance && isLowRelevance(item)) return false;
    if (language && language !== "all" && String(item?.language || "") !== language) {
      return false;
    }
    // 0 views means "the platform did not say" (Facebook always, Instagram sometimes),
    // so the view floor never hides it; it is ranked on engagement instead.
    const viewCount = toNumber(item?.views);
    if (floor > 0 && viewCount > 0 && viewCount < floor) return false;
    if (ageLimitMs > 0) {
      // Facebook search often gives no date at all; such a reel stays visible.
      const undatedFacebook = !item?.posted_at && platformOf(item) === "facebook";
      const posted = Date.parse(item?.posted_at || "");
      // An unparseable date is not silently kept when an age limit is set.
      if (!undatedFacebook && !Number.isFinite(posted)) return false;
      if (!undatedFacebook && now - posted > ageLimitMs) return false;
    }
    return true;
  });
}

/**
 * The tab list: hide the items the team marked "Not relevant", and never show a
 * row twice even if the API returned it twice.
 */
export function visibleItems(items, { includeHidden = false } = {}) {
  const seen = new Set();
  const result = [];
  for (const item of items || []) {
    const id = String(item?.video_id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!includeHidden && String(item?.status || "new") === "hidden") continue;
    result.push(item);
  }
  return result;
}

/** One call for the Latest tab, in the order the grid paints. */
export function buildLatestView(items, { sort, ...filters } = {}) {
  return sortItems(filterItems(visibleItems(items), filters), sort);
}

/** The Shortlist tab is only the rows the team kept. */
export function buildShortlistView(items, { sort, platform = "all" } = {}) {
  const shortlisted = (items || []).filter(
    (item) =>
      String(item?.status || "") === "shortlisted"
      && (platform === "all" || platformOf(item) === platform),
  );
  return sortItems(shortlisted, sort);
}
