/**
 * Trend source (seed) helpers.
 *
 * The database stores `lower(trim(term))` so the unique (term, kind) index is a
 * plain btree; everything that writes or matches a term goes through this file so
 * the API, the Settings card and the per-seed counts cannot drift.
 */

export const SEED_KINDS = ["search", "hashtag"];

export const SEED_KIND_LABELS = {
  search: "Search",
  hashtag: "Hashtag",
};

export const SEED_TERM_MAX = 80;

/**
 * Normalise one term.
 *
 * A hashtag is stored without its leading "#" because the actor takes the tag,
 * not the URL fragment; the UI puts the "#" back for display.
 */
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
export function validateSeed({ term, kind }) {
  const normalised = normalizeSeedTerm(term);
  if (!normalised) return { ok: false, error: "Enter a search term" };
  if (normalised.length > SEED_TERM_MAX) {
    return { ok: false, error: `Keep the term under ${SEED_TERM_MAX} characters` };
  }
  if (kind !== undefined && !SEED_KINDS.includes(kind)) {
    return { ok: false, error: "Choose search or hashtag" };
  }
  return { ok: true, term: normalised };
}
