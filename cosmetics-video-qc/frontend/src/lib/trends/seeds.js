/**
 * Trend source (seed) helpers.
 *
 * The database stores `lower(trim(term))` so the unique (term, kind) index is a
 * plain btree; everything that writes or matches a term goes through this file so
 * the API, the Settings card and the per-seed counts cannot drift.
 */

import {
  DEFAULT_PLATFORM,
  DEFAULT_REGION,
  REGIONS,
  SCANNABLE_PLATFORMS,
  SEED_KINDS_BY_PLATFORM,
} from "./constants.js";

export const SEED_KINDS = [
  "search",
  "hashtag",
  "youtube_search",
  "youtube_chart",
  "instagram_search",
  "facebook_search",
];

export const SEED_KIND_LABELS = {
  search: "Search",
  hashtag: "Hashtag",
  youtube_search: "Search",
  youtube_chart: "Trending chart",
  instagram_search: "Keyword",
  facebook_search: "Search",
};

/** YouTube video category ids a chart source can use (term holds the id). */
export const YOUTUBE_CHART_CATEGORIES = [
  { id: "26", label: "Howto & Style" },
  { id: "23", label: "Comedy" },
  { id: "24", label: "Entertainment" },
  { id: "22", label: "People & Blogs" },
];

/** The platform a stored seed belongs to (old rows have no column value). */
export function seedPlatform(seed) {
  const stored = String(seed?.platform || "").toLowerCase();
  if (SCANNABLE_PLATFORMS.includes(stored)) return stored;
  const kind = String(seed?.kind || "");
  if (kind.startsWith("youtube")) return "youtube";
  if (kind.startsWith("instagram")) return "instagram";
  if (kind.startsWith("facebook")) return "facebook";
  return DEFAULT_PLATFORM;
}

/** The kinds a platform can use ("hashtag" stays valid for TikTok rows already stored). */
export function kindsForPlatform(platform) {
  const kinds = SEED_KINDS_BY_PLATFORM[platform] || [];
  return platform === "tiktok" ? [...kinds, "hashtag"] : kinds;
}

export function normalizeRegion(value) {
  const region = String(value || DEFAULT_REGION).toLowerCase();
  return REGIONS.includes(region) ? region : DEFAULT_REGION;
}

/** What the Settings list shows for a chart source: the category name, not "26". */
export function displaySeedLabel(seed) {
  if (seed?.kind === "youtube_chart") {
    const match = YOUTUBE_CHART_CATEGORIES.find((cat) => cat.id === String(seed.term));
    return match ? `Most popular: ${match.label}` : `Most popular: category ${seed.term}`;
  }
  return displaySeedTerm(seed?.term, seed?.kind);
}

export const SEED_TERM_MAX = 80;

/**
 * Normalise one term.
 *
 * A hashtag is stored without its leading "#" because the actor takes the tag,
 * not the URL fragment; the UI puts the "#" back for display.
 */
/**
 * An Instagram source is ONE word (the Instagram actor answers nothing else), written
 * the way a hashtag is: no spaces, no "#".
 */
export function isSingleWordTerm(term) {
  return /^[\p{L}\p{N}_]+$/u.test(String(term || ""));
}

export function normalizeSeedTerm(value) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#+/, "")
    .trim();
  return text.toLowerCase();
}

/** What the Settings list shows for a term: hashtags get their "#" back. */
export function displaySeedTerm(term, kind) {
  const text = String(term || "");
  return kind === "hashtag" ? `#${text}` : text;
}

/** Client-side validation that mirrors the route, so the form can explain itself. */
export function validateSeed({ term, kind, platform }) {
  const normalised = normalizeSeedTerm(term);
  if (!normalised) return { ok: false, error: "Enter a search term" };
  if (normalised.length > SEED_TERM_MAX) {
    return { ok: false, error: `Keep the term under ${SEED_TERM_MAX} characters` };
  }
  if (kind !== undefined && !SEED_KINDS.includes(kind)) {
    return { ok: false, error: "Choose a valid source type" };
  }
  if (platform !== undefined && kind !== undefined && !kindsForPlatform(platform).includes(kind)) {
    return { ok: false, error: "That source type does not belong to this platform" };
  }
  if (kind === "instagram_search" && !isSingleWordTerm(normalised)) {
    return { ok: false, error: "Instagram sources are one word, like skincare or grwm" };
  }
  if (kind === "youtube_chart" && !YOUTUBE_CHART_CATEGORIES.some((cat) => cat.id === normalised)) {
    return { ok: false, error: "Choose a YouTube category" };
  }
  return { ok: true, term: normalised };
}
