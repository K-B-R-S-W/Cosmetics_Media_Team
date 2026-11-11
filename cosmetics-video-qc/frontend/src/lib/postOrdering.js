/**
 * P19 — one ordering rule for the competitor organic feed.
 *
 * The API orders BEFORE it slices, and the browser must never re-order a page. The
 * effective date is posted_at with post_date as the fallback; a row with neither goes
 * last ("Date unknown"). Every comparison ends with the id, so paging is stable: two
 * requests can never repeat or skip a post when dates or counts tie.
 *
 * Pure, so the API route and the unit tests share exactly the same rules.
 */

export const SORT_OPTIONS = Object.freeze([
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "likes", label: "Most likes" },
  { value: "views", label: "Most views" },
  { value: "engagement", label: "Highest engagement" },
]);

export const SORT_VALUES = Object.freeze(SORT_OPTIONS.map((option) => option.value));
export const DEFAULT_SORT = "newest";

export const PAGE_SIZE_OPTIONS = Object.freeze([25, 50, 100, 250, "all"]);
export const DEFAULT_PAGE_SIZE = 50;
/** "All" means this many rows: the hard server cap, never an unbounded query. */
export const MAX_PAGE_SIZE = 1000;

const SORT_ALIASES = {
  newest: "newest",
  "newest-first": "newest",
  date_desc: "newest",
  oldest: "oldest",
  "oldest-first": "oldest",
  date_asc: "oldest",
  likes: "likes",
  views: "views",
  engagement: "engagement",
};

export function normalizeSort(value) {
  const key = String(value ?? "").trim().toLowerCase();
  return SORT_ALIASES[key] || DEFAULT_SORT;
}

/** The page-size query value, clamped to the hard cap. */
export function normalizeLimit(value) {
  if (value === "all" || value === "All") return MAX_PAGE_SIZE;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(number)));
}

/** A positive offset, or 0. */
export function normalizeOffset(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.trunc(number);
}

function toTime(value) {
  if (value === null || value === undefined || value === "") return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/** posted_at, falling back to post_date, as epoch milliseconds (or null). */
export function effectivePostTime(post = {}) {
  return toTime(post.posted_at ?? post.date ?? post.post_date);
}

/** The known count (0 stays 0), or null when the platform hides it. */
function knownNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/** (likes + comments + shares) / views, only from the parts that exist; views may be 0. */
export function engagementScore(post = {}) {
  const views = knownNumber(post.views);
  if (views === null || views <= 0) return null;
  let interactions = 0;
  let known = 0;
  for (const key of ["likes", "comments", "shares"]) {
    const value = knownNumber(post[key]);
    if (value !== null) {
      interactions += value;
      known += 1;
    }
  }
  return known ? interactions / views : null;
}

function compareIds(a, b) {
  const left = String(a?.id ?? "");
  const right = String(b?.id ?? "");
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Null dates always sort last, whatever the direction of the date sort. */
function compareDates(a, b, direction) {
  const left = effectivePostTime(a);
  const right = effectivePostTime(b);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left === right) return 0;
  return direction === "desc" ? right - left : left - right;
}

function compareNumbers(a, b, descending = true) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (a === b) return 0;
  return descending ? b - a : a - b;
}

/** The comparator for one sort value; always ends on the id for a stable page. */
export function postComparator(sort = DEFAULT_SORT) {
  const value = normalizeSort(sort);
  return (a, b) => {
    let result = 0;
    if (value === "oldest") {
      result = compareDates(a, b, "asc");
    } else if (value === "likes") {
      result = compareNumbers(knownNumber(a?.likes), knownNumber(b?.likes)) || compareDates(a, b, "desc");
    } else if (value === "views") {
      result = compareNumbers(knownNumber(a?.views), knownNumber(b?.views)) || compareDates(a, b, "desc");
    } else if (value === "engagement") {
      result = compareNumbers(engagementScore(a), engagementScore(b)) || compareDates(a, b, "desc");
    } else {
      result = compareDates(a, b, "desc");
    }
    return result || compareIds(a, b);
  };
}

/** A new, server-ordered array. Never mutates the input. */
export function sortPosts(posts = [], sort = DEFAULT_SORT) {
  return [...(Array.isArray(posts) ? posts : [])].sort(postComparator(sort));
}

/**
 * P19/P21: "unclassified" is the honest bucket for a NULL content_type (a post saved
 * before classification), never a synonym for "other".
 */
export function filterByContentType(posts = [], value = "all") {
  const wanted = String(value ?? "").trim().toLowerCase();
  if (!wanted || wanted === "all") return [...posts];
  if (wanted === "unclassified") {
    return posts.filter((post) => String(post?.content_type ?? "").trim() === "");
  }
  return posts.filter((post) => String(post?.content_type ?? "").trim().toLowerCase() === wanted);
}

/** The page for one offset/limit; the caller has already sorted the full list. */
export function paginatePosts(posts = [], { offset = 0, limit = DEFAULT_PAGE_SIZE } = {}) {
  const start = normalizeOffset(offset);
  const size = normalizeLimit(limit);
  return {
    rows: posts.slice(start, start + size),
    offset: start,
    limit: size,
    total: posts.length,
  };
}
