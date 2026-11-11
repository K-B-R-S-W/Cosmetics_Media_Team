/**
 * P20 — Our brands (competitors.is_own = true) versus Tracked Competitors.
 *
 * Pure helpers shared by the settings route, the page and the tests, so the two blocks
 * can never drift: own rows are only ever read/written by the own block, and tracked rows
 * by the tracked block.
 */

export const MAX_OWN_BRANDS = 2;

/** Split raw `competitors` rows by the is_own flag (never mutates the input). */
export function splitCompetitorsByScope(rows = []) {
  const own = [];
  const tracked = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.is_own === true) own.push(row);
    else tracked.push(row);
  }
  return { own, tracked };
}

/** Unique, non-empty brand names in the order they appear. */
export function ownBrandNames(list = []) {
  const seen = new Set();
  const names = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const name = String(entry?.name ?? "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/**
 * The own-block validation: at most two brands, each with a name and at least one
 * platform link. Returns an error string or null.
 */
export function ownBrandsValidationError(list = []) {
  const entries = Array.isArray(list) ? list : [];
  if (ownBrandNames(entries).length > MAX_OWN_BRANDS) {
    return `Our brands is limited to ${MAX_OWN_BRANDS} brands`;
  }
  for (const entry of entries) {
    const name = String(entry?.name ?? "").trim();
    if (!name) return "Every own brand needs a display name";
    const links = ["instagram_handle", "tiktok_handle", "facebook_url", "youtube_url"]
      .map((field) => String(entry?.[field] ?? "").trim())
      .filter(Boolean);
    if (!links.length) {
      return `${name} needs at least one platform link (Instagram, TikTok, Facebook or YouTube)`;
    }
  }
  return null;
}
