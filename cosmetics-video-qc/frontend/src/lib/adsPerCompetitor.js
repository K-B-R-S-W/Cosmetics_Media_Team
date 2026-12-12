/**
 * Ads per competitor, chosen at click time (P4.1 A2 follow-up).
 *
 * "Check progress" asks how many of each competitor's newest ads the run should keep
 * (1-30, default 2). The choice is remembered in the browser, the backend re-validates
 * it, and both the UI and the route reject anything outside the range.
 *
 * Pure functions only: the popup and the API route share them, so the copy, the cap
 * and the estimate can never drift from the rule.
 */

export const MIN_ADS_PER_COMPETITOR = 1;
export const MAX_ADS_PER_COMPETITOR = 30;
export const DEFAULT_ADS_PER_COMPETITOR = 2;
export const ADS_PER_COMPETITOR_STORAGE_KEY = "competitors.adsPerCompetitor";

/**
 * The Meta actor cannot sort by recency, so the backend always asks it for at least
 * this many items per platform (mirror of ITEMS_REQUESTED_PER_PLATFORM in
 * backend/config/competitor_check.py; a parity test keeps them equal).
 */
export const ITEMS_REQUESTED_PER_PLATFORM = 30;

export function itemsPerPlatform(adsPerCompetitor) {
  // parseAdsPerCompetitor clamps to 1..30, so a stale or hostile value can never
  // inflate the request (the backend validates the same range again).
  return Math.max(ITEMS_REQUESTED_PER_PLATFORM, parseAdsPerCompetitor(adsPerCompetitor));
}

/** Total Apify items one run asks for: competitors x max(30, N). */
export function estimatedItems(competitorCount, adsPerCompetitor) {
  const count = Number(competitorCount);
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.trunc(count) * itemsPerPlatform(adsPerCompetitor);
}

/**
 * List price of the Meta ad actor per 1,000 results. Used only for the estimate shown
 * in the popup (the real cost comes back from Apify in `cost_usd`).
 */
export const PRICE_PER_1000_ITEMS_USD = 2.3;

export function estimatedCostUsd(competitorCount, adsPerCompetitor, pricePer1000 = PRICE_PER_1000_ITEMS_USD) {
  const items = estimatedItems(competitorCount, adsPerCompetitor);
  const price = Number(pricePer1000);
  if (!Number.isFinite(price) || price < 0) return 0;
  return Math.round(((items / 1000) * price) * 1e6) / 1e6;
}

/** Format the estimate for the popup ("$0.046" / "under $0.01"). */
export function formatEstimate(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "not available";
  if (number > 0 && number < 0.01) return "under $0.01";
  return `$${number.toFixed(number < 1 ? 3 : 2)}`;
}

/** Strict check for the API route: a whole number inside 1..30 (no coercion). */
export function isAdsPerCompetitorValid(value) {
  if (typeof value !== "number" || !Number.isInteger(value)) return false;
  return value >= MIN_ADS_PER_COMPETITOR && value <= MAX_ADS_PER_COMPETITOR;
}

/**
 * Lenient parse for the UI (a text input, a remembered string). Anything unusable
 * falls back to the default instead of throwing.
 */
export function parseAdsPerCompetitor(value, fallback = DEFAULT_ADS_PER_COMPETITOR) {
  const number = Number(String(value ?? "").trim());
  if (!Number.isInteger(number)) return fallback;
  if (number < MIN_ADS_PER_COMPETITOR || number > MAX_ADS_PER_COMPETITOR) return fallback;
  return number;
}

/** Step the stepper by one inside the cap (never returns an out-of-range value). */
export function stepAdsPerCompetitor(current, delta) {
  const base = parseAdsPerCompetitor(current);
  const next = base + (Number(delta) || 0);
  return Math.min(MAX_ADS_PER_COMPETITOR, Math.max(MIN_ADS_PER_COMPETITOR, next));
}

/** The remembered choice, or the default when storage is empty/unavailable. */
export function rememberedAdsPerCompetitor(storage) {
  try {
    const raw = storage?.getItem?.(ADS_PER_COMPETITOR_STORAGE_KEY);
    return parseAdsPerCompetitor(raw);
  } catch (_) {
    return DEFAULT_ADS_PER_COMPETITOR;
  }
}

/** Remember the choice; a blocked storage (private mode) is never fatal. */
export function rememberAdsPerCompetitor(storage, value) {
  const safe = parseAdsPerCompetitor(value);
  try {
    storage?.setItem?.(ADS_PER_COMPETITOR_STORAGE_KEY, String(safe));
  } catch (_) {
    /* storage unavailable: the popup still works, it just forgets */
  }
  return safe;
}

/** The line under the stepper: what one run will ask for and roughly cost. */
export function runEstimateLines(competitorCount, adsPerCompetitor) {
  const items = estimatedItems(competitorCount, adsPerCompetitor);
  const cost = estimatedCostUsd(competitorCount, adsPerCompetitor);
  return {
    items,
    costUsd: cost,
    itemsLabel: `${competitorCount} competitor(s) x max(${ITEMS_REQUESTED_PER_PLATFORM}, ${parseAdsPerCompetitor(adsPerCompetitor)}) = ${items} Apify items`,
    costLabel: `Estimated ads cost ${formatEstimate(cost)} (profile snapshots are charged per brand on top)`,
  };
}
