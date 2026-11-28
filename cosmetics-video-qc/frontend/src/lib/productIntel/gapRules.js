/**
 * CHECKPOINT 14 D14.1b — which verified pairs may count as a "gap".
 *
 * The Dashboard's "Biggest gaps" and the "Price gap by store" medians describe how
 * far a competitor's price sits from ours for THE SAME product. Two kinds of pair
 * break that meaning even though they are correctly matched:
 *
 *   1. A BUNDLE. "OGX Biotin & Collagen Shampoo 385ml" against "…Shampoo &
 *      Conditioner 385ml" is one bottle against a two-item pack. The matcher
 *      already refuses this as a name-only decision (0b.5), but an equal barcode
 *      overrides it — correctly, because the store printed the same barcode. It is
 *      still the wrong product to price against.
 *
 *   2. A MULTI-PACK without a marker. A listing at very close to 2x, 3x or more of
 *      our price is a pack, not a premium. We cannot prove it from the title, so we
 *      do not count it as a gap; we do not unmatch it either.
 *
 * IMPORTANT: this module decides DISPLAY only. It never changes a match, and the
 * pair stays visible in Price Comparison (carrying a "check pack size" marker).
 *
 * The vocabulary is a deliberate mirror of `backend/product_intel/normalise.py`
 * (`ITEM_TYPE_WORDS`, `TEXTURE_WORDS`, `BUNDLE_MARKER_RE`, `TWO_IN_ONE_RE`). It is
 * duplicated rather than shared because the Python module runs in the worker and
 * this one in the browser; a test pins the two lists to each other so they cannot
 * drift apart silently.
 */

/** Countable items. A texture word is NOT one (see normalise.py). */
export const ITEM_TYPE_WORDS = [
  "shampoo",
  "conditioner",
  "cleanser",
  "toner",
  "serum",
  "moisturizer",
  "moisturiser",
  "mask",
  "scrub",
  "sunscreen",
  "essence",
  "ampoule",
  "exfoliant",
  "body wash",
  "body lotion",
  "lipstick",
  "foundation",
  "powder",
  "perfume",
];

/** Texture / carrier words: one product described two ways. */
export const TEXTURE_WORDS = ["gel", "foam", "oil", "cream", "lotion", "mist", "balm", "wash"];

const BUNDLE_MARKER_RE =
  /\b(?:set|kit|bundle|duo|trio|combo|pack\s+of\s+\d+|\d+\s*(?:pcs?|pieces?|pack)|x\s*\d+|\d+\s*x|free\s+gift|with\s+free)\b/i;

/** "2 in 1" is NOT a bundle on its own (owner decision, 0b.5). */
const TWO_IN_ONE_RE = /\b2\s*in\s*1\b/gi;

/** Lowercase, strip accents, unify the ampersand forms, collapse whitespace. */
export function normaliseTitle(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u2019|\u2018/g, "'")
    .replace(/&amp;|&/gi, " and ")
    .replace(/\+/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The singular countable item types named in a title. */
export function productTypeSet(text) {
  const words = new Set(normaliseTitle(text).split(" ").filter(Boolean));
  const found = [];
  for (const item of ITEM_TYPE_WORDS) {
    const parts = item.split(" ");
    const present =
      parts.length === 1
        ? words.has(parts[0]) || words.has(`${parts[0]}s`)
        : parts.every((part) => words.has(part));
    if (present) found.push(item);
  }
  return found.sort();
}

/** Does the title carry a bundle marker ("set", "pack of 2", "x2")? */
export function bundleMarker(text) {
  const value = String(text || "").replace(TWO_IN_ONE_RE, " ");
  return BUNDLE_MARKER_RE.test(value);
}

/**
 * The ratio we treat as a pack: within 8% of an integer of 2 or more.
 * 1.9x–2.1x, 2.8x–3.2x and so on.
 */
export function packRatio(ourPrice, theirPrice) {
  const ours = Number(ourPrice);
  const theirs = Number(theirPrice);
  if (!(ours > 0) || !(theirs > 0)) return false;
  const ratio = theirs / ours;
  if (ratio < 2 * 0.92) return false;
  const nearest = Math.round(ratio);
  if (nearest < 2) return false;
  return Math.abs(ratio - nearest) <= nearest * 0.08;
}

/**
 * Should this pair be excluded from the Dashboard's gap figures?
 *
 * Returns the decision AND the reason, so the report can count causes and the UI
 * can explain itself rather than silently dropping a row.
 */
export function gapEligibility({ ourTitle, theirTitle, ourPrice, theirPrice }) {
  const ourTypes = productTypeSet(ourTitle);
  const theirTypes = productTypeSet(theirTitle);
  const sameSet =
    ourTypes.length === theirTypes.length &&
    ourTypes.every((type, index) => type === theirTypes[index]);

  // A different SET of countable items is a different product: one bottle against
  // a shampoo-and-conditioner pack. Checked on the competitor AND our own title, so
  // a store that names the bundle on our side is caught too.
  if (!sameSet) {
    return { excluded: true, reason: "bundle", our_types: ourTypes, their_types: theirTypes };
  }
  if (bundleMarker(theirTitle) || bundleMarker(ourTitle)) {
    return { excluded: true, reason: "bundle", our_types: ourTypes, their_types: theirTypes };
  }
  if (packRatio(ourPrice, theirPrice)) {
    return {
      excluded: true,
      reason: "pack_ratio",
      our_types: ourTypes,
      their_types: theirTypes,
    };
  }
  return { excluded: false, reason: null, our_types: ourTypes, their_types: theirTypes };
}
