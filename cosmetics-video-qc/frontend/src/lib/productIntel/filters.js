import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "./constants.js";
import { sortReviewRows } from "./review.js";
import { normaliseText } from "./text.js";

export function rawParam(params, key, fallback = "") {
  const value = params?.get?.(key);
  return value === null || value === undefined ? fallback : value;
}

export function parsePage(value) {
  const number = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(number) && number > 0 ? number : 1;
}

export function parsePageSize(value) {
  const number = Number.parseInt(String(value ?? ""), 10);
  return PAGE_SIZES.includes(number) ? number : DEFAULT_PAGE_SIZE;
}

export function parseTableParams(params) {
  return {
    page: parsePage(rawParam(params, "page", "1")),
    pageSize: parsePageSize(rawParam(params, "pageSize", String(DEFAULT_PAGE_SIZE))),
    sort: rawParam(params, "sort", ""),
    dir: rawParam(params, "dir", "asc") === "desc" ? "desc" : "asc",
  };
}

export function paginate(rows, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeSize = PAGE_SIZES.includes(Number(pageSize)) ? Number(pageSize) : DEFAULT_PAGE_SIZE;
  const start = (safePage - 1) * safeSize;
  return {
    rows: rows.slice(start, start + safeSize),
    total: rows.length,
    page: safePage,
    pageSize: safeSize,
    pages: Math.max(1, Math.ceil(rows.length / safeSize)),
  };
}

function includesText(value, query) {
  return normaliseText(value).includes(normaliseText(query));
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function parsePriceFilters(params) {
  return {
    brand: rawParam(params, "brand"),
    store: rawParam(params, "store"),
    status: rawParam(params, "status"),
    priority: rawParam(params, "priority"),
    position: rawParam(params, "position"),
    stock: rawParam(params, "stock"),
    minGap: numberOrNull(rawParam(params, "minGap", "")),
    family: rawParam(params, "family"),
    q: rawParam(params, "q"),
    trust: rawParam(params, "trust", "strict"),
  };
}

export function filterPriceRows(rows, filters) {
  return rows.filter((row) => {
    if (filters.brand && row.brand_key !== filters.brand) return false;
    if (filters.store && !(row.store_ids || []).includes(filters.store)) return false;
    if (filters.status && row.status !== filters.status) return false;
    if (filters.priority && row.priority !== filters.priority) return false;
    if (filters.suspect && !(row.suspect_matches > 0)) return false;
    // CHECKPOINT 13 D15.5: `position` selects an EXCLUSIVE class, so a chip shows
    // exactly the rows it counted. The old test was membership in any position,
    // which made overlapping chips whose counts could not add up.
    if (filters.position && pricePositionClass(row) !== filters.position) return false;
    if (filters.stock && !(row.stock_states || []).includes(filters.stock)) return false;
    // D2: `edition` is no longer a Price Comparison filter. The row still CARRIES
    // `editions` (the data layer and the matching logic are untouched), it is simply
    // not offered as a filter here any more.
    if (filters.family && row.family_key !== filters.family) return false;
    if (filters.minGap !== null && (row.max_cheaper_gap_pct === null || row.max_cheaper_gap_pct < filters.minGap)) {
      return false;
    }
    if (filters.q && !includesText(row.search || `${row.brand || row.brand_key} ${row.name} ${row.sku}`, filters.q)) {
      return false;
    }
    return true;
  });
}

/**
 * The ONE price-position class of a row: exactly one of the five chips.
 *
 * CHECKPOINT 13 D15.5. Two things were wrong with the chips:
 *
 *   1. THEY DID NOT ADD UP. Each chip counted "does this row have this position
 *      anywhere", and a row can hold several positions at once (89 of 1,239 rows
 *      did), so the four chips summed to 1,335 on a base of 1,239.
 *   2. "NO COMPETITOR OFFER" HID TWO DIFFERENT CAUSES. A row with no offer at all
 *      and a row whose only offers are out of stock were both counted as 799, and
 *      "no competitor offer" is wrong for the second: the store DOES list it.
 *
 * The chips are now EXCLUSIVE and taken from the cheapest AVAILABLE offer, which
 * is the same offer the Gap column prints:
 *
 *   no_offer       no accepted match at all
 *   no_stock       accepted matches exist, but none is in stock and current
 *   competitor_cheaper  the cheapest available offer is below our price by >2%
 *   tie                 within 2% of our price
 *   we_cheapest         the cheapest available offer is above our price by >2%
 *
 * `row.gap_pct` and `row.offers_available` are computed by buildPriceRows from
 * that same cheapest available offer, so the class cannot disagree with the
 * rendered gap. `filterPriceRows` then applies the class, so a chip's count and
 * the rows it shows are the same predicate.
 */
export const PRICE_POSITION_CLASSES = [
  "competitor_cheaper",
  "tie",
  "we_cheapest",
  "no_stock",
  "no_offer",
];

export function pricePositionClass(row) {
  if (!row) return "no_offer";
  if ((row.offers_available || 0) <= 0) {
    return (row.offers_total || 0) > 0 ? "no_stock" : "no_offer";
  }
  const pct = Number(row.gap_pct);
  if (!Number.isFinite(pct)) return "tie";
  if (pct < -2) return "competitor_cheaper";
  if (pct > 2) return "we_cheapest";
  return "tie";
}

/** Exclusive counts, over the SAME base the table pages. They sum to `all`. */
export function pricePositionCounts(rows = []) {
  const counts = { all: rows.length };
  for (const key of PRICE_POSITION_CLASSES) counts[key] = 0;
  for (const row of rows) counts[pricePositionClass(row)] += 1;
  return counts;
}

function compareValues(left, right, sort, dir) {
  const direction = dir === "desc" ? -1 : 1;
  let a = left;
  let b = right;
  if (sort === "brand") {
    a = left.brand_key || "";
    b = right.brand_key || "";
  } else if (sort === "name") {
    a = left.name || "";
    b = right.name || "";
  } else if (sort === "our_price") {
    a = left.our_price;
    b = right.our_price;
  } else if (sort === "offer_count") {
    a = left.offer_count;
    b = right.offer_count;
  } else if (sort === "gap_lkr") {
    a = left.gap_lkr;
    b = right.gap_lkr;
  } else {
    a = left.gap_pct;
    b = right.gap_pct;
  }
  if (typeof a === "string" || typeof b === "string") {
    return direction * String(a || "").localeCompare(String(b || ""));
  }
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return direction * (Number(a) - Number(b));
}

export function sortPriceRows(rows, sort = "gap_pct", dir = "asc") {
  return [...rows].sort((left, right) => compareValues(left, right, sort, dir));
}

export function parseChangeFilters(params) {
  return {
    event: rawParam(params, "event"),
    store: rawParam(params, "store"),
    brand: rawParam(params, "brand"),
    from: rawParam(params, "from"),
    to: rawParam(params, "to"),
    matchedOnly: rawParam(params, "matchedOnly") === "1",
    q: rawParam(params, "q"),
    priority: rawParam(params, "priority"),
    theirStatus: rawParam(params, "theirStatus"),
  };
}

export function filterChangeRows(rows, filters) {
  return rows.filter((row) => {
    if (filters.event && row.event_type !== filters.event) return false;
    if (filters.store && row.store_id !== filters.store) return false;
    if (filters.brand && row.brand_key !== filters.brand) return false;
    if (filters.matchedOnly && !row.matched) return false;
    if (filters.priority && row.priority !== filters.priority) return false;
    if (filters.theirStatus && row.their_status?.key !== filters.theirStatus) return false;
    if (filters.q && !includesText(row.search || `${row.title} ${row.store_domain}`, filters.q)) return false;
    if (filters.from && String(row.observed_at || "") < filters.from) return false;
    if (filters.to) {
      const end = `${filters.to}T23:59:59.999Z`;
      if (String(row.observed_at || "") > end) return false;
    }
    return true;
  });
}

export function parseBrandFilters(params) {
  return {
    q: rawParam(params, "q"),
    carried: rawParam(params, "carried", "all"),
    store: rawParam(params, "store"),
    state: rawParam(params, "state"),
    // CHECKPOINT 15 A2: the default view is "carried by at least one COMPETITOR
    // store", and the brands with none are one collapsed group. `group` selects
    // which of those two sets is being paged, so the page never has to load all
    // 855 rows (their cells make a ~1.5 MB payload).
    group: rawParam(params, "group", "competitor"),
    sort: rawParam(params, "sort", ""),
    dir: rawParam(params, "dir", ""),
  };
}

/**
 * Is this brand carried by at least one store that is not ours?
 *
 * The authoritative value is `competitor_stores_carrying`, written by the builder.
 * A payload from before that field existed falls back to the cells — but a cell does
 * NOT record whether its store is ours, so the caller may pass `ownStoreId` to make
 * the fallback exact. Without it the fallback is deliberately CONSERVATIVE in the
 * safe direction: a brand with any presence is treated as having competitor
 * presence, so a real brand is never hidden. Only a brand with NO presence at all is
 * grouped as absent, which is the case the group exists for.
 */
export function hasCompetitorPresence(row, { ownStoreId = null } = {}) {
  if (Number.isFinite(Number(row?.competitor_stores_carrying))) {
    return Number(row.competitor_stores_carrying) > 0;
  }
  const found = Object.entries(row?.cells || {}).filter(
    ([storeId, cell]) => cell?.state === "products_found" && (!ownStoreId || storeId !== String(ownStoreId)),
  );
  return found.length > 0;
}

/**
 * The brands this view pages, before the user's own filters.
 *
 * `competitor` (default) is every brand with competitor presence.
 * `none` is the collapsed "Not found at any competitor" group.
 * `all` is everything, which is what "Show all brands" switches to.
 */
export function brandGroupRows(rows, group) {
  if (group === "all") return rows;
  if (group === "none") return rows.filter((row) => !hasCompetitorPresence(row));
  return rows.filter((row) => hasCompetitorPresence(row));
}

/**
 * Sort the brand matrix.
 *
 * Brand and Stores are always available; a store column sorts by that store's
 * in-stock count, then total, so the most present brand comes first. Brands with no
 * cell at that store sort last rather than being treated as zero-in-stock, because
 * "not listed" and "listed, none in stock" are different facts.
 */
export function sortBrandRows(rows, sort, dir) {
  if (!sort) return rows;
  const ascending = dir === "asc";
  const valueOf = (row) => {
    if (sort === "brand") return String(row.label || "").toLowerCase();
    if (sort === "stores") return Number(row.stores_carrying || 0);
    if (sort === "offers") return Number(row.total_products || 0);
    if (sort.startsWith("cell:")) {
      const cell = row.cells?.[sort.slice(5)];
      if (!cell || cell.state !== "products_found") return -1;
      return Number(cell.available_count || 0) * 100000 + Number(cell.count || 0);
    }
    return 0;
  };
  return [...rows].sort((left, right) => {
    const a = valueOf(left);
    const b = valueOf(right);
    if (a === b) return String(left.label || "").localeCompare(String(right.label || ""));
    return ascending ? (a < b ? -1 : 1) : (a > b ? -1 : 1);
  });
}

export function filterBrandRows(rows, filters) {
  let result = rows.filter((row) => {
    if (filters.q && !includesText(`${row.label} ${row.brand_key}`, filters.q)) return false;
    if (filters.carried === "yes" && !row.carried) return false;
    if (filters.carried === "no" && row.carried) return false;
    if (filters.store) {
      const cell = row.cells?.[filters.store];
      if (!cell) return false;
    }
    if (filters.state) {
      const states = Object.values(row.cells || {}).map((cell) => cell.state);
      if (!states.includes(filters.state)) return false;
    }
    return true;
  });
  // CHECKPOINT 15 A2: the default ordering is by competitor reach, then offers,
  // because the matrix answers "where are we missing this brand". An explicit sort
  // from a column header overrides it.
  if (filters.sort) {
    result = sortBrandRows(result, filters.sort, filters.dir);
  } else {
    result = [...result].sort(
      (left, right) =>
        Number(right.competitor_stores_carrying || 0) - Number(left.competitor_stores_carrying || 0) ||
        Number(right.stores_carrying || 0) - Number(left.stores_carrying || 0) ||
        Number(right.total_products || 0) - Number(left.total_products || 0) ||
        String(left.label || "").localeCompare(String(right.label || "")),
    );
  }
  return result;
}

export function parseReviewFilters(params) {
  return {
    reason: rawParam(params, "reason"),
    q: rawParam(params, "q"),
  };
}

export function filterReviewRows(rows, filters) {
  const filtered = rows.filter((row) => {
    if (filters.reason && row.reason !== filters.reason) return false;
    if (filters.q && !includesText(`${row.our_title} ${row.offer_title} ${row.store_domain}`, filters.q)) {
      return false;
    }
    return true;
  });
  return sortReviewRows(filtered);
}

export function toQueryString(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values || {})) {
    if (value === null || value === undefined || value === "") continue;
    params.set(key, String(value));
  }
  return params.toString();
}
