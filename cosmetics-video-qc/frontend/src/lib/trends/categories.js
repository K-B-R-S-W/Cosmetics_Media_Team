/**
 * Relevance category helpers, shared by the API route and the Settings editor so
 * the two cannot drift. Dependency-free: it is imported by a client component.
 */

export const CATEGORY_LABEL_MAX = 40;
export const KEYWORD_MAX_LENGTH = 40;
export const KEYWORDS_MAX = 60;

/** "Skincare skits" -> "skincare-skits". Empty when nothing usable is left. */
export function slugifyCategory(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/**
 * One keyword list from a comma / newline separated string or an array: lower-case,
 * trimmed, de-duplicated, empties dropped. Matching is whole-word on the backend, so
 * a leading "#" is stripped (a hashtag matches its bare word).
 */
export function normalizeKeywords(value) {
  const parts = Array.isArray(value) ? value : String(value ?? "").split(/[,\n]/);
  const out = [];
  for (const part of parts) {
    const text = String(part ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^#+/, "")
      .trim()
      .toLowerCase();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** Keywords as the editor's text field shows them. */
export function keywordsToText(keywords) {
  return (keywords || []).join(", ");
}

export function validateCategoryInput({ label, include, exclude }) {
  const cleanLabel = String(label ?? "").replace(/\s+/g, " ").trim();
  if (!cleanLabel) return { ok: false, error: "Enter a category name" };
  if (cleanLabel.length > CATEGORY_LABEL_MAX) {
    return { ok: false, error: `Keep the name under ${CATEGORY_LABEL_MAX} characters` };
  }
  const includeKeywords = normalizeKeywords(include);
  const excludeKeywords = normalizeKeywords(exclude);
  for (const list of [includeKeywords, excludeKeywords]) {
    if (list.length > KEYWORDS_MAX) {
      return { ok: false, error: `Use at most ${KEYWORDS_MAX} keywords per list` };
    }
    if (list.some((word) => word.length > KEYWORD_MAX_LENGTH)) {
      return { ok: false, error: `Keep each keyword under ${KEYWORD_MAX_LENGTH} characters` };
    }
  }
  if (includeKeywords.length === 0) {
    return { ok: false, error: "Add at least one keyword that belongs to this category" };
  }
  return {
    ok: true,
    label: cleanLabel,
    includeKeywords,
    excludeKeywords,
  };
}
