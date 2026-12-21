// Competitor product status and our priority. PURE: callers pass `now`.
//
// Everything here is what a store published or what our own reads observed. No
// store publishes "discontinued", so nothing is ever labelled that way.
//
// The limits are mirrored in backend/product_intel/offer_status.py; a parity
// test keeps the two equal.

export const LONG_OUT_DAYS = 30;
export const MAX_READ_GAP_DAYS = 14;
export const LOW_STOCK_LIMIT = 5;
export const BACK_IN_STOCK_DAYS = 7;

export const OFFER_STATUS_LABELS = {
  in_stock: "In stock",
  low_stock: "Low stock",
  preorder: "Pre-order",
  out_of_stock: "Out of stock",
  out_30: "Out 30+ days",
  not_listed: "No longer listed",
  gone_30: "Gone 30+ days",
  not_enough: "Not enough data",
};

/** Most urgent first. A product takes the most urgent of its variants. */
export const PRIORITY_ORDER = ["restock", "opportunity", "scarce", "normal", "not_enough"];

export const PRIORITY_LABELS = {
  restock: "Restock now",
  opportunity: "Opportunity",
  scarce: "Getting scarce",
  normal: "Normal",
  not_enough: "Not enough data",
};

const DAY_MS = 24 * 60 * 60 * 1000;

function time(value) {
  const ms = typeof value === "number" || value instanceof Date ? Number(value) : Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

/** True only when the value is a real time no older than the read-gap limit. */
export function isFresh(value, now) {
  const at = time(value);
  return at !== null && time(now) - at <= MAX_READ_GAP_DAYS * DAY_MS;
}

/** "2 Dec", in Sri Lanka time. */
export function shortDate(value) {
  const at = time(value);
  if (at === null) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Colombo",
  }).format(new Date(at));
}

function status(key, extra = {}) {
  return { key, label: OFFER_STATUS_LABELS[key], since: null, fresh: true, ...extra };
}

/**
 * The status of one competitor listing. First match wins.
 *
 * `lastFullScanAt` is the store's last complete full scan: only that can say a
 * listing is still absent.
 */
export function offerStatus(offer, { now = Date.now(), lastFullScanAt = null } = {}) {
  if (!offer) return status("not_enough", { fresh: false });
  if (offer.removed_at) {
    return status(offer.gone_confirmed_at ? "gone_30" : "not_listed", {
      since: offer.removed_at,
      fresh: isFresh(lastFullScanAt, now),
    });
  }
  const stock = String(offer.stock_state || "");
  if (!isFresh(offer.observed_at, now) || (stock !== "in_stock" && stock !== "out_of_stock")) {
    return status("not_enough", { fresh: false });
  }
  if (offer.preorder) return status("preorder");
  if (stock === "out_of_stock") {
    const since = time(offer.out_of_stock_since);
    const long = since !== null && time(offer.observed_at) - since >= LONG_OUT_DAYS * DAY_MS;
    return status(long ? "out_30" : "out_of_stock", { since: offer.out_of_stock_since || null });
  }
  const left = Number(offer.low_stock_left);
  if (offer.low_stock_left != null && left > 0 && left <= LOW_STOCK_LIMIT) {
    return status("low_stock", { label: `Low stock (${left} left)`, left });
  }
  return status("in_stock");
}

/** "Out 30+ days since 2 Dec": the status with the date it is counted from. */
export function statusText(value) {
  if (!value) return "";
  return value.since ? `${value.label} since ${shortDate(value.since)}` : value.label;
}

const HAS = new Set(["in_stock", "low_stock"]);
const SOFT = new Set(["low_stock", "preorder"]);
const NONE = new Set(["out_of_stock", "out_30", "not_listed", "gone_30"]);

/**
 * What to do about one of our variants.
 *
 * `statuses` are the offerStatus() values of its CONFIRMED competitor matches.
 * A listing we cannot vouch for stops any answer it could change.
 */
export function variantPriority(variant, statuses = [], { now = Date.now() } = {}) {
  const stock = String(variant?.stock_state || "");
  if (!statuses.length || (stock !== "in_stock" && stock !== "out_of_stock")) return "not_enough";
  if (!isFresh(variant?.observed_at, now)) return "not_enough";
  const known = statuses.filter((item) => item.fresh && item.key !== "not_enough");
  const unknown = known.length < statuses.length;
  if (stock === "out_of_stock") {
    if (known.some((item) => HAS.has(item.key))) return "restock";
    return unknown ? "not_enough" : "normal";
  }
  if (known.some((item) => item.key === "in_stock")) return "normal";
  if (unknown) return "not_enough";
  if (known.some((item) => SOFT.has(item.key))) return "scarce";
  return known.every((item) => NONE.has(item.key)) ? "opportunity" : "normal";
}

export function mostUrgent(priorities = []) {
  return PRIORITY_ORDER.find((key) => priorities.includes(key)) || "not_enough";
}

/** store id -> when its last complete full-catalogue scan finished. */
export function lastFullScanByStore(storeScans = []) {
  const latest = {};
  for (const scan of storeScans) {
    if (String(scan.status) !== "complete" || String(scan.scope) !== "full_catalogue") continue;
    const at = scan.finished_at || scan.updated_at || scan.created_at;
    const key = String(scan.store_id);
    if (time(at) !== null && (!latest[key] || time(at) > time(latest[key]))) latest[key] = at;
  }
  return latest;
}

/** Offer ids that came back into stock within the badge window. */
export function backInStockIds(events = [], now = Date.now()) {
  const since = time(now) - BACK_IN_STOCK_DAYS * DAY_MS;
  return new Set(
    events
      .filter((event) => event.event_type === "back_in_stock" && time(event.observed_at) >= since)
      .map((event) => String(event.offer_id)),
  );
}
