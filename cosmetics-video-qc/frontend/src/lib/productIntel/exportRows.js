// Product Intel export: the three sheets of the purchasing workbook, as plain data.
//
// PURE. No queries, no clock (callers pass `now`), no spreadsheet library, so it is
// unit-tested directly. The formatting lives in exportWorkbook.js (server only).
//
// Rules, from the owner:
//   * Verified matches only. Suspect matches are included and flagged, never hidden.
//   * Real values only. Unknown is `null` (an empty cell), never 0 and never a guess.
//   * Prices, gaps and counts are numbers, so Excel can sort, filter and pivot them.
//   * Everything is exported; the screen filters do not apply.

import {
  CONFIDENCE_LABELS,
  EDITION_LABELS,
  EVENT_LABELS,
  POSITION_LABELS,
  RECORD_STATUS,
  STATUS_EVENT_TYPES,
  STOCK_EVENT_TYPES,
  STOCK_LABELS,
  stockTransition,
} from "./constants.js";
import { PRIORITY_LABELS, mostUrgent } from "./offerStatus.js";
import { sizeLabel } from "./text.js";

export const EXPORT_WINDOW_DAYS = 30;

/** Same events the app calls a price move. Discounts are price moves for a buyer. */
export const PRICE_EVENT_TYPES = new Set([
  "price_increase",
  "price_decrease",
  "discount_started",
  "discount_ended",
]);

export const NOT_VERIFIED = "Not verified";

const DAY_MS = 24 * 60 * 60 * 1000;
// Sri Lanka has no daylight saving: UTC+05:30 all year.
const COLOMBO_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const finite = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const money = (value) => {
  const number = finite(value);
  return number === null ? null : Math.round(number * 100) / 100;
};

const positive = (value) => {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
};

const time = (value) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * A Date whose UTC fields are the Sri Lanka wall clock. A spreadsheet stores a
 * date with no time zone, so shifting once here makes Excel show the Colombo time
 * whatever time zone the buyer's computer is in.
 */
export function colomboDate(value, { dateOnly = false } = {}) {
  const ms = time(value);
  if (ms === null) return null;
  const shifted = new Date(ms + COLOMBO_OFFSET_MS);
  if (!dateOnly) return shifted;
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}

/** "not_detected" style codes and unknown words, made readable. */
function words(code, labels = {}) {
  const text = String(code ?? "").trim();
  if (!text) return "";
  if (labels[text]) return labels[text];
  const spaced = text.replaceAll("_", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// ---------------------------------------------------------------------------
// Position: the same ±2% rule as the Price Comparison chips (filters.js).
// ---------------------------------------------------------------------------

export const POSITION = {
  competitor_cheaper: POSITION_LABELS.competitor_cheaper,
  tie: POSITION_LABELS.tie,
  we_cheapest: POSITION_LABELS.we_cheapest,
  out_of_stock: "Competitor out of stock",
  removed: "Listing removed",
  edition_unverified: "Edition not verified",
  edition_differs: "Edition differs",
  no_offer: "No competitor offer",
  not_comparable: "Not comparable",
};

/**
 * The position of ONE competitor offer against our price.
 *
 * `available` (data.js) is false for more than "out of stock": a removed listing, a
 * non-LKR price and an edition that is not the same all drop it too. Each gets its
 * own honest label instead of being called "out of stock".
 */
export function offerPosition(offer) {
  if (!offer?.available) {
    if (offer?.removed_at) return POSITION.removed;
    if (String(offer?.stock_state || "") !== "in_stock") return POSITION.out_of_stock;
    // In stock but still not counted: the app only compares offers whose edition
    // (country / version) is the same or not stated. Say which it is.
    if (offer?.edition_relation === "unverified") return POSITION.edition_unverified;
    if (offer?.edition_relation === "mismatch") return POSITION.edition_differs;
    return POSITION.not_comparable;
  }
  const pct = finite(offer.difference_pct);
  if (pct === null) return POSITION.not_comparable;
  if (pct < -2) return POSITION.competitor_cheaper;
  if (pct > 2) return POSITION.we_cheapest;
  return POSITION.tie;
}

// ---------------------------------------------------------------------------
// Events: the window, and the latest price / stock move per offer.
// ---------------------------------------------------------------------------

/** Events inside the window, newest first. Invalid dates are dropped, not guessed. */
export function eventsInWindow(events = [], now = Date.now(), days = EXPORT_WINDOW_DAYS) {
  const since = now - days * DAY_MS;
  return events
    .map((event) => ({ event, at: time(event.observed_at) }))
    .filter(({ at }) => at !== null && at >= since && at <= now + DAY_MS)
    .sort((left, right) => right.at - left.at)
    .map(({ event }) => event);
}

/** `{ price: {latest, count}, stock: {latest} }` per offer id, from events newest first. */
export function latestMovesByOffer(windowEvents = []) {
  const moves = new Map();
  for (const event of windowEvents) {
    const key = String(event.offer_id || "");
    if (!key) continue;
    if (!moves.has(key)) moves.set(key, { price: { latest: null, count: 0 }, stock: { latest: null } });
    const entry = moves.get(key);
    if (PRICE_EVENT_TYPES.has(event.event_type)) {
      entry.price.count += 1;
      if (!entry.price.latest) entry.price.latest = event;
    } else if (STOCK_EVENT_TYPES.has(event.event_type)) {
      if (!entry.stock.latest) entry.stock.latest = event;
    }
  }
  return moves;
}

function priceBefore(event) {
  return positive(event?.previous_value?.price);
}
function priceAfter(event) {
  return positive(event?.current_value?.price);
}

/** The change in LKR: the stored value, else computed from the two prices, else unknown. */
function changeLkr(event) {
  const stored = finite(event?.change_lkr);
  if (stored !== null) return money(stored);
  const before = priceBefore(event);
  const after = priceAfter(event);
  return before !== null && after !== null ? money(after - before) : null;
}

function changePct(event) {
  const stored = finite(event?.change_pct);
  if (stored !== null) return Math.round(stored * 10) / 10;
  const before = priceBefore(event);
  const after = priceAfter(event);
  return before !== null && after !== null ? Math.round(((after - before) * 1000) / before) / 10 : null;
}

// ---------------------------------------------------------------------------
// Sheet 2: Product vs Competitors (one row per our product variant x store).
// ---------------------------------------------------------------------------

function flagText(flags) {
  return (flags || []).map((flag) => flag.label || flag.code).filter(Boolean).join("; ");
}

function ourRegular(variant) {
  return money(variant.compare_at_lkr) ?? money(variant.price_lkr);
}

function ourSale(variant) {
  return variant.sale_price_text ? money(variant.price_lkr) : null;
}

function productColumns(row, variant) {
  const size = variant.size || row.size || null;
  return {
    brand: row.brand || "",
    product: variant.title || row.name || "",
    size: size ? sizeLabel(size) : "",
    sku: /^_+\d+$/.test(String(variant.sku || "")) ? "" : String(variant.sku || ""),
    ourRegular: ourRegular(variant),
    ourSale: ourSale(variant),
    ourPrice: money(variant.effective_price_lkr),
    ourStock: words(variant.stock_state, STOCK_LABELS) || "Unknown",
    ourUnit: money(variant.unit_price_lkr),
    recordStatus: words(variant.status, RECORD_STATUS),
    priority: PRIORITY_LABELS[variant.priority] || PRIORITY_LABELS.not_enough,
  };
}

const EMPTY_THEIRS = {
  store: "",
  theirTitle: "",
  theirPrice: null,
  theirRegular: null,
  theirStock: "",
  theirStatus: "",
  statusSince: null,
  lastSeen: null,
  url: "",
  gapLkr: null,
  gapPct: null,
  cheapest: "",
  theirUnit: null,
  confidence: "",
  flags: "",
  edition: "",
  prevPrice: null,
  moveLkr: null,
  movePct: null,
  move: "",
  movedOn: null,
  moves30: null,
  stockMove: "",
  stockMovedOn: null,
};

function priceMoveColumns(moves) {
  const latest = moves?.price?.latest;
  if (!latest) {
    // An offer WITH history data and no move is a real "No change"; an offer we have
    // no events for at all is the same fact within the window: nothing moved.
    return { prevPrice: null, moveLkr: null, movePct: null, move: "No change", movedOn: null, moves30: 0 };
  }
  return {
    prevPrice: priceBefore(latest),
    moveLkr: changeLkr(latest),
    movePct: changePct(latest),
    move: words(latest.event_type, EVENT_LABELS),
    movedOn: colomboDate(latest.observed_at, { dateOnly: true }),
    moves30: moves.price.count,
  };
}

function stockMoveColumns(moves) {
  const latest = moves?.stock?.latest;
  if (!latest) return { stockMove: "", stockMovedOn: null };
  return {
    stockMove: stockTransition(latest.event_type, latest.previous_value?.stock, latest.current_value?.stock),
    stockMovedOn: colomboDate(latest.observed_at, { dateOnly: true }),
  };
}

/**
 * One row per (our variant x verified competitor offer). A variant with no verified
 * offer gets ONE row saying so, because a coverage gap is information a buyer needs.
 *
 * `priceRows` is the output of buildPriceRows (data.js): the same numbers the
 * Price Comparison table shows.
 */
export function buildComparisonRows(priceRows = [], windowEvents = []) {
  const moves = latestMovesByOffer(windowEvents);
  const rows = [];
  for (const row of priceRows) {
    for (const variant of row.variants || []) {
      const ours = productColumns(row, variant);
      const offers = variant.offers || [];
      if (!offers.length) {
        rows.push({
          ...ours,
          ...EMPTY_THEIRS,
          move: "",
          moves30: null,
          position: POSITION.no_offer,
          positionKey: "no_offer",
          sortStore: "",
          sortPrice: Infinity,
        });
        continue;
      }
      const available = offers.filter((offer) => offer.available);
      const cheapestPrice = available.length
        ? Math.min(...available.map((offer) => Number(offer.effective_price_lkr)))
        : null;
      for (const offer of offers) {
        const offerMoves = moves.get(String(offer.id));
        const price = positive(offer.effective_price_lkr);
        const position = offerPosition(offer);
        rows.push({
          ...ours,
          store: offer.store_domain || "",
          theirTitle: offer.title || "",
          theirPrice: money(price),
          theirRegular: money(offer.compare_at_lkr) ?? money(offer.price_lkr),
          theirStock: words(offer.stock_state, STOCK_LABELS) || "Unknown",
          theirStatus: offer.status?.label || "",
          statusSince: colomboDate(offer.status?.since, { dateOnly: true }),
          lastSeen: colomboDate(offer.observed_at, { dateOnly: true }),
          url: offer.source_url || "",
          gapLkr: offer.available ? money(offer.difference_lkr) : null,
          gapPct: offer.available && finite(offer.difference_pct) !== null
            ? Math.round(Number(offer.difference_pct) * 10) / 10
            : null,
          position,
          positionKey: position,
          cheapest: offer.available && price !== null && price === cheapestPrice ? "Yes" : "No",
          theirUnit: money(offer.unit_price_lkr),
          confidence: words(offer.confidence, CONFIDENCE_LABELS),
          flags: flagText(offer.flags),
          edition: words(offer.edition_relation, EDITION_LABELS),
          ...priceMoveColumns(offerMoves),
          ...stockMoveColumns(offerMoves),
          sortStore: String(offer.store_domain || ""),
          sortPrice: offer.available && price !== null ? price : Infinity,
        });
      }
    }
  }
  return rows.sort(
    (left, right) =>
      left.brand.localeCompare(right.brand) ||
      left.product.localeCompare(right.product) ||
      left.sortPrice - right.sortPrice ||
      left.sortStore.localeCompare(right.sortStore),
  );
}

// ---------------------------------------------------------------------------
// Sheet 3: Price Changes (one row per event, matched offers only).
// ---------------------------------------------------------------------------

/** offer id -> { row, variant, offer } for every VERIFIED offer of one of our products. */
export function indexMatchedOffers(priceRows = []) {
  const index = new Map();
  for (const row of priceRows) {
    for (const variant of row.variants || []) {
      for (const offer of variant.offers || []) {
        const key = String(offer.id);
        if (!index.has(key)) index.set(key, { row, variant, offer });
      }
    }
  }
  return index;
}

export function buildChangeRows(priceRows = [], windowEvents = [], stores = []) {
  const index = indexMatchedOffers(priceRows);
  const domainById = Object.fromEntries((stores || []).map((store) => [String(store.id), store.domain]));
  // One listing can be matched to two of our variants: the more urgent one wins.
  const priorityByOffer = new Map();
  for (const row of priceRows) {
    for (const variant of row.variants || []) {
      for (const offer of variant.offers || []) {
        const key = String(offer.id);
        const current = priorityByOffer.get(key);
        const next = variant.priority || "not_enough";
        priorityByOffer.set(key, current ? mostUrgent([current, next]) : next);
      }
    }
  }
  const rows = [];
  for (const event of windowEvents) {
    const hit = index.get(String(event.offer_id));
    if (!hit) continue; // not matched to one of our products: out of scope by decision
    const { row, variant, offer } = hit;
    const stockEvent = STOCK_EVENT_TYPES.has(event.event_type);
    const priceEvent = !stockEvent && !STATUS_EVENT_TYPES.has(event.event_type);
    rows.push({
      when: colomboDate(event.observed_at),
      store: offer.store_domain || domainById[String(event.store_id)] || "",
      brand: row.brand || "",
      ourProduct: variant.title || row.name || "",
      theirTitle: offer.title || "",
      event: words(event.event_type, EVENT_LABELS),
      eventKey: event.event_type,
      priceBefore: priceEvent ? priceBefore(event) : null,
      priceAfter: priceEvent ? priceAfter(event) : null,
      changeLkr: priceEvent ? changeLkr(event) : null,
      changePct: priceEvent ? changePct(event) : null,
      stockBefore: stockEvent ? words(event.previous_value?.stock, STOCK_LABELS) : "",
      stockAfter: stockEvent ? words(event.current_value?.stock, STOCK_LABELS) : "",
      stockNow: words(offer.stock_state, STOCK_LABELS) || "Unknown",
      theirStatus: offer.status?.label || "",
      priority: PRIORITY_LABELS[priorityByOffer.get(String(event.offer_id))] || "",
      theirPriceNow: money(offer.effective_price_lkr),
      ourPrice: money(variant.effective_price_lkr),
      url: offer.source_url || "",
    });
  }
  return rows; // windowEvents is already newest first
}

// ---------------------------------------------------------------------------
// Sheet 1: Brand Presence (one row per brand).
// ---------------------------------------------------------------------------

/**
 * `matrix` is buildBrandMatrix (data.js): the rows the Brand Presence tab shows.
 *
 * A competitor cell is:
 *   a number   products listed there (0 = checked in a complete scan, not carried)
 *   NOT_VERIFIED   the store was not fully scanned, or only a brand page was seen
 *
 * Our rank: 1 + the number of competitors that list MORE products of the brand than
 * we do, ranked among us plus every competitor that carries it. Only when we carry it.
 */
export function buildBrandPresence({ matrix = [], stores = [], storeHealth = [], ownProducts = [], ownVariants = [] }) {
  const healthById = Object.fromEntries((storeHealth || []).map((row) => [String(row.store_id), row]));
  const competitors = (stores || [])
    .filter((store) => !store.is_own)
    .map((store) => {
      const health = healthById[String(store.id)];
      return {
        id: String(store.id),
        domain: store.domain || "",
        notFullyScanned: !health?.has_complete_full_scan || Boolean(health?.is_partial),
      };
    });

  const stockByProduct = new Map();
  for (const variant of ownVariants) {
    const key = String(variant.own_product_id || "");
    if (variant.stock_state === "in_stock") stockByProduct.set(key, true);
  }
  const ours = new Map();
  for (const product of ownProducts) {
    const brand = String(product.brand_key || "");
    if (!brand) continue;
    const entry = ours.get(brand) || { products: 0, inStock: 0 };
    entry.products += 1;
    if (stockByProduct.get(String(product.id))) entry.inStock += 1;
    ours.set(brand, entry);
  }

  const rows = matrix.map((item) => {
    const mine = ours.get(String(item.brand_key)) || { products: 0, inStock: 0 };
    const carries = mine.products > 0;
    const cells = {};
    let carrying = 0;
    let moreThanUs = 0;
    for (const store of competitors) {
      const cell = item.cells?.[store.id];
      if (!cell) {
        cells[store.id] = NOT_VERIFIED;
        continue;
      }
      if (cell.state === "products_found") {
        const count = Number(cell.count) || 0;
        cells[store.id] = count;
        if (count > 0) carrying += 1;
        if (count > mine.products) moreThanUs += 1;
      } else if (cell.state === "not_detected") {
        cells[store.id] = 0;
      } else {
        cells[store.id] = NOT_VERIFIED;
      }
    }
    return {
      brand: item.label || item.brand_key || "",
      weCarry: carries ? "Yes" : "No",
      ourProducts: carries ? mine.products : 0,
      ourInStock: carries ? mine.inStock : 0,
      competitorsCarrying: carrying,
      ourRank: carries ? moreThanUs + 1 : null,
      rankedAmong: carries ? carrying + 1 : null,
      cells,
    };
  });

  rows.sort(
    (left, right) =>
      Number(right.weCarry === "Yes") - Number(left.weCarry === "Yes") ||
      right.competitorsCarrying - left.competitorsCarrying ||
      right.ourProducts - left.ourProducts ||
      left.brand.localeCompare(right.brand),
  );
  return { competitors, rows };
}

// ---------------------------------------------------------------------------
// The whole export.
// ---------------------------------------------------------------------------

export function buildExportData({
  priceRows = [],
  matrix = [],
  stores = [],
  storeHealth = [],
  ownProducts = [],
  ownVariants = [],
  events = [],
  now = Date.now(),
}) {
  const windowEvents = eventsInWindow(events, now);
  const brandPresence = buildBrandPresence({ matrix, stores, storeHealth, ownProducts, ownVariants });
  const comparison = buildComparisonRows(priceRows, windowEvents);
  const changes = buildChangeRows(priceRows, windowEvents, stores);
  return {
    brandPresence,
    comparison,
    changes,
    meta: {
      exportedAt: now,
      windowDays: EXPORT_WINDOW_DAYS,
      counts: {
        brands: brandPresence.rows.length,
        comparison: comparison.length,
        changes: changes.length,
      },
    },
  };
}
