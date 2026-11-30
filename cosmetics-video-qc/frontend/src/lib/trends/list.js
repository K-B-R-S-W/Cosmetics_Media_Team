/**
 * The shared list/sort/filter logic for Latest Trends.
 *
 * Kept out of the component so a unit test can pin the behaviour the API and the
 * grid must agree on: the same sort order, the same filters, the same dedupe.
 */

import { SORT_KEYS } from "./constants.js";

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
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
export function filterItems(items, { language = "all", minViews = 0, maxAgeDays = 0, now = Date.now() } = {}) {
  const floor = toNumber(minViews);
  const ageLimitMs = toNumber(maxAgeDays) > 0 ? toNumber(maxAgeDays) * 86_400_000 : 0;
  return (items || []).filter((item) => {
    if (language && language !== "all" && String(item?.language || "") !== language) {
      return false;
    }
    if (floor > 0 && toNumber(item?.views) < floor) return false;
    if (ageLimitMs > 0) {
      const posted = Date.parse(item?.posted_at || "");
      // An unparseable date is not silently kept when an age limit is set.
      if (!Number.isFinite(posted)) return false;
      if (now - posted > ageLimitMs) return false;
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
export function buildLatestView(items, { language, minViews, maxAgeDays, sort, now } = {}) {
  return sortItems(
    filterItems(visibleItems(items), { language, minViews, maxAgeDays, now }),
    sort,
  );
}

/** The Shortlist tab is only the rows the team kept. */
export function buildShortlistView(items, { sort } = {}) {
  const shortlisted = (items || []).filter(
    (item) => String(item?.status || "") === "shortlisted",
  );
  return sortItems(shortlisted, sort);
}
