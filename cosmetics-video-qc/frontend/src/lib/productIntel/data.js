import { ownAliases, ownRules } from "./companyVocab.js";
import { computeKpis, availableOffersForRecord, acceptsMatch, recordStatus } from "./kpi.js";
import {
  brandGroupRows,
  filterBrandRows,
  filterChangeRows,
  filterPriceRows,
  filterReviewRows,
  hasCompetitorPresence,
  paginate,
  sortPriceRows,
} from "./filters.js";
import {
  familyKey,
  isStoreName,
  normaliseText,
  primarySize,
  storeNameKeys,
  storeVendorKey,
  unitPriceLkr,
} from "./text.js";
import { gapEligibility } from "./gapRules.js";
import { flagsFor, suspectCodes } from "./flags.js";
import { rateLimitsByStore } from "./rateLimit.js";
import { brightDataByStore } from "./brightdata.js";
import { CHANGE_EVENT_TYPES, STATUS_EVENT_TYPES } from "./constants.js";
import { backInStockIds, lastFullScanByStore, mostUrgent, offerStatus, variantPriority } from "./offerStatus.js";

/**
 * The size to show for one of our products.
 *
 * The structured size is authoritative. When it is missing, the size parsed
 * from the title is used and marked, so the UI can say "from the title" rather
 * than presenting a guess as stored data. 80 of 1,244 own records have no
 * structured size.
 */
function primarySizeValue(variant, product) {
  const structured = primarySize(variant);
  if (structured) return { ...structured, parsed: false };
  const fromTitle = primarySize(variant?.title || product?.title || "");
  if (fromTitle) return { ...fromTitle, parsed: true };
  return null;
}

// PostgREST serves at most db-max-rows per request (1,000 on this project), so
// a page larger than this silently truncates. Pages are fetched in parallel.
const PAGE = 1000;
export const MAX_ROWS = 60000;
const COUNT_PAGE = 1000;

// CHECKPOINT 11C: brand keys that are not brands. Kept in step with the backend
// normaliser (C.1): a quantity token such as "12pcs" or "1pc", a store name, or a
// bare generic word.
const NON_BRAND_KEY_RE = /^\d+(?:pcs?|pieces?|pack|packs|ml|g|kg|l|oz)$/i;
const GENERIC_BRAND_WORDS = new Set([
  "combo",
  "gift",
  "set",
  "pack",
  "bundle",
  "new",
  "sale",
  "offer",
  "free",
  "cosmetics",
  "cosmeticslk",
  "beauty",
  "natural",
  "care",
  "skin",
  "hair",
  "unbranded",
  "unknown",
]);

// Only the columns the KPI and table builders read. The full `evidence` JSON is
// an order of magnitude larger than the rest of a match row and is needed only
// for the handful of rows shown on the current page (see hydrateMatchDetailByIds).
export const COLS = {
  stores:
    "id,domain,display_name,is_own,platform,extraction_route,base_url,brand_source,barcode_source,stock_source,brand_scope_available,background_job,is_enabled,apify_fallback_enabled,notes",
  storeScans:
    "id,scan_id,store_id,status,scope,started_at,finished_at,records_read,expected_records,price_parse_rate,duration_sec,request_count,cost_usd,http_status,error_class,errors,note,updated_at,created_at",
  // The job row carries the worker's own progress and rate-limit facts. There
  // is no details column on product_intel_store_scans, so this is the existing
  // JSONB column the task allows; no migration is needed.
  scanJobs:
    "id,scan_id,store_id,status,worker_id,details,started_at,finished_at,updated_at,created_at",
  ownProducts:
    "id,store_id,external_product_id,handle,title,vendor,brand_key,product_type,source_url,image_source_url",
  ownVariants:
    "id,own_product_id,external_variant_id,sku,barcode,gtin,manufacturer_code,brand_key,title,options,size_text,size_value,size_unit,country_edition,regular_price_text,sale_price_text,currency,price_lkr,compare_at_lkr,effective_price_lkr,stock_state,stock_source,source_url,image_url,observed_at,manual_exclusion_reason",
  // The list columns. `decision_detail` and `review_note` are NOT here: they are
  // the two largest text columns on the row, they are rendered only when a
  // review row is expanded, and the review route fetches them for the page it
  // actually shows. A list read that carried them was paying for 55,548 rejected
  // rows' prose to render nothing.
  matches:
    "id,own_variant_id,store_id,offer_id,confidence,reason,state,system_rule,reviewed_by,reviewed_at,created_at,updated_at,evidence->edition",
  // The full set, for the two places that genuinely show a decision: the review
  // page's 50 rows and one product's detail. Never used for a bulk list read.
  matchesDetail:
    "id,own_variant_id,store_id,offer_id,confidence,reason,decision_detail,state,system_rule,reviewed_by,reviewed_at,review_note,created_at,updated_at,evidence",
  offers:
    "id,store_id,external_product_id,external_variant_id,variant_key,title,brand_key,brand_raw,variant_text,size_text,size_value,size_unit,country_edition,source_url,image_url,regular_price_text,sale_price_text,currency,price_lkr,compare_at_lkr,effective_price_lkr,stock_state,observed_at,removed_at,out_of_stock_since,preorder,low_stock_left,gone_confirmed_at",
  // The offer list columns: `COLS.offers` MINUS the three extractor identity
  // columns (`external_product_id`, `external_variant_id`, `variant_key`).
  // Nothing in the frontend reads them — the UI joins on `offers.id` — so the
  // subset is exactly the set of fields a response can contain, and switching a
  // loader to it cannot change a rendered value. Kept as a literal, not a
  // computed slice, so the column contract is greppable.
  offersList:
    "id,store_id,title,brand_key,brand_raw,variant_text,size_text,size_value,size_unit,country_edition,source_url,image_url,regular_price_text,sale_price_text,currency,price_lkr,compare_at_lkr,effective_price_lkr,stock_state,observed_at,removed_at,out_of_stock_since,preorder,low_stock_left,gone_confirmed_at",
  events:
    "id,store_id,offer_id,event_type,previous_value,current_value,change_pct,change_lkr,scan_id,observed_at,created_at",
};

/**
 * The match states a LIST read ever needs.
 *
 * Why this is exactly right rather than merely smaller:
 *
 *   * `recordStatus` inspects accepted and pending rows only, so the KPI
 *     partition, the price rows and the dashboard are unchanged by dropping
 *     rejected and sibling rows.
 *   * `buildPriceRows` builds `offers_total` from VERIFIED (accepted) offers
 *     only, and `pricePositionClass` reads `offers_available`/`offers_total`.
 *     A rejected row therefore cannot move a chip count.
 *   * Price Changes only needs "is this offer verified", which is accepted.
 *   * Brand Presence reads no match at all.
 *
 * `sibling` is NOT included even though it is a decision state: nothing reads
 * it (the review queue is rejected-or-pending and the KPIs treat it as neither
 * accepted nor pending), so including it would only cost bytes.
 *
 * One place does need more: the product-detail route, which counts the rejected
 * candidates for ONE product. It filters by `own_variant_id` and is never a bulk
 * read, so it asks for them explicitly via `loadProductMatches`.
 */
export const LIST_MATCH_STATES = ["accepted", "pending"];

export async function countRows(supabase, table, { filters = [] } = {}) {
  let query = supabase.from(table).select("id", { count: "exact", head: true });
  for (const [method, ...args] of filters) {
    query = query[method](...args);
  }
  const { count, error } = await query;
  if (error) throw error;
  return Number(count || 0);
}

async function fetchRange(supabase, table, select, filters, order, from, to) {
  let query = supabase.from(table).select(select);
  for (const [method, ...args] of filters) {
    query = query[method](...args);
  }
  if (order?.column) {
    query = query.order(order.column, { ascending: order.ascending !== false });
  }
  const { data, error } = await query.range(from, to);
  if (error) throw error;
  return data || [];
}

export async function fetchAll(
  supabase,
  table,
  {
    select = "*",
    filters = [],
    order = null,
    maxRows = MAX_ROWS,
    pageSize = PAGE,
    parallel = true,
  } = {},
) {
  if (!parallel) {
    const rows = [];
    let from = 0;
    while (rows.length < maxRows) {
      const page = await fetchRange(
        supabase,
        table,
        select,
        filters,
        order,
        from,
        from + pageSize - 1,
      );
      if (!page.length) break;
      rows.push(...page);
      if (page.length < pageSize) break;
      from += pageSize;
    }
    return rows;
  }

  // A count first, then every page at once. Pages are independent, so this is
  // one round trip of latency instead of one per page.
  // A count first, then every page. Pages are independent, so this removes one
  // round trip per page — but they are issued in BOUNDED WAVES.
  //
  // CHECKPOINT 15: this used to fire EVERY page at once. That was fine at ~18k
  // matches, but the full scan took the table to ~55k, which is 56 concurrent
  // range queries, and the database began cancelling them with
  //   57014  canceling statement due to statement timeout
  // so the whole Product Intel load failed. Six at a time keeps the latency win
  // without exhausting the connection and statement budget.
  const total = Math.min(
    await countRows(supabase, table, { filters }),
    maxRows,
  );
  if (total <= 0) return [];
  const offsets = [];
  for (let from = 0; from < total; from += pageSize) offsets.push(from);
  const CONCURRENCY = 6;
  const pages = [];
  for (let index = 0; index < offsets.length; index += CONCURRENCY) {
    const wave = offsets.slice(index, index + CONCURRENCY);
    const settled = await Promise.all(
      wave.map((from) =>
        fetchRange(supabase, table, select, filters, order, from, from + pageSize - 1),
      ),
    );
    pages.push(...settled);
  }
  return pages.flat().slice(0, maxRows);
}

export async function loadStores(supabase) {
  const read = (select) => fetchAll(supabase, "product_intel_stores", { select, order: { column: "domain" } });
  try {
    return await read(`${COLS.stores},counts_in_analysis`);
  } catch (error) {
    // Before migration 072 the column does not exist: every store counts, as it always did.
    if (!/counts_in_analysis/i.test(String(error?.message || error))) throw error;
    return read(COLS.stores);
  }
}

/**
 * The stores that may take part in a calculation: our own store, and any store that is
 * switched on (brand Active and its Product Intel switch) AND direct. A switched-off or
 * non-direct ("reference only") store is still listed on Stores & Scans, but its offers,
 * matches and events never reach a price position, brand matrix, change count or KPI.
 */
export function inAnalysis(store) {
  if (!store) return false;
  if (store.is_own) return true;
  return store.is_enabled !== false && store.counts_in_analysis !== false;
}

/** Keep only the rows of stores that count. Each list is filtered by its `store_id`. */
export function restrictToAnalysisStores(data) {
  const stores = (data.stores || []).filter(inAnalysis);
  const ids = new Set(stores.map((store) => String(store.id)));
  const keep = (rows) => (rows ? rows.filter((row) => ids.has(String(row.store_id))) : rows);
  const out = { ...data, stores };
  for (const key of ["storeScans", "matches", "offers", "events", "eventOffers", "listings"]) {
    if (key in data) out[key] = keep(data[key]);
  }
  return out;
}

export async function loadStoreScans(supabase) {
  return fetchAll(supabase, "product_intel_store_scans", {
    select: COLS.storeScans,
    order: { column: "finished_at", ascending: false },
    maxRows: 4000,
  });
}

export async function loadScanJobs(supabase, limit = 500) {
  return fetchAll(supabase, "product_intel_scan_jobs", {
    select: COLS.scanJobs,
    order: { column: "created_at", ascending: false },
    maxRows: Math.min(Math.max(1, Number(limit) || 500), 4000),
    pageSize: 1000,
  });
}

/**
 * The resume cursors, one per (store, feed pass).
 *
 * A missing table (migration 052 not applied yet) is not an error: the scan
 * simply has no cursor and starts at page 1, exactly as before this feature.
 */
export async function loadFeedCheckpoints(supabase) {
  try {
    return await fetchAll(supabase, "product_intel_feed_checkpoints", {
      select:
        "id,store_id,feed_pass,next_page,pages_read_total,page_size,feed_host,updated_at,last_429_at",
      order: { column: "updated_at", ascending: false },
      maxRows: 200,
      pageSize: 200,
    });
  } catch {
    return [];
  }
}

/** The freshness window, mirroring PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS. */
export function feedCheckpointMaxAgeHours(env = process.env) {
  const raw = Number(env?.PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS);
  return Number.isFinite(raw) && raw > 0 ? raw : 24;
}

/**
 * The newest cursor per store, shaped for the UI.
 *
 * A store is read with exactly one feed pass at a time, so the newest row for
 * that store is the one a resume would use. The freshness window is attached
 * here because the browser does not read server environment variables.
 */
export function latestFeedCheckpointsByStore(checkpoints, env = process.env) {
  const byStore = {};
  for (const row of checkpoints || []) {
    const id = String(row?.store_id || "");
    if (!id) continue;
    const current = byStore[id];
    const stamp = String(row.updated_at || "");
    if (!current || stamp >= String(current.updated_at || "")) {
      byStore[id] = {
        next_page: row.next_page,
        pages_read_total: row.pages_read_total,
        feed_pass: row.feed_pass,
        page_size: row.page_size,
        updated_at: row.updated_at,
        last_429_at: row.last_429_at,
        max_age_hours: feedCheckpointMaxAgeHours(env),
      };
    }
  }
  return byStore;
}

export async function loadOwnProducts(supabase) {
  return fetchAll(supabase, "product_intel_own_products", {
    select: COLS.ownProducts,
    order: { column: "title" },
  });
}

export async function loadOwnVariants(supabase) {
  return fetchAll(supabase, "product_intel_own_variants", { select: COLS.ownVariants });
}

/**
 * The matches every list view needs: accepted and pending only.
 *
 * 55,548 of the 57,582 live rows are rejected. They are invisible to the KPI
 * partition, to the price rows, to the chips and to Price Changes, so a list
 * read that fetched them was downloading ~67 MB to render nothing — the single
 * largest piece of the egress. See `LIST_MATCH_STATES` for why accepted+pending
 * is the exact set rather than a convenient subset.
 *
 * The returned shape is unchanged: `evidence` is still an object, carrying only
 * the edition relation the list columns select.
 */
export async function loadMatches(supabase) {
  const rows = await fetchAll(supabase, "product_intel_matches", {
    select: COLS.matches,
    filters: [["in", "state", LIST_MATCH_STATES]],
    order: { column: "id" },
    pageSize: COUNT_PAGE,
  });
  return rows.map((row) => ({
    ...row,
    evidence: row.edition ? { edition: row.edition } : {},
  }));
}

/**
 * Every match for ONE product, whatever its state.
 *
 * This is the only bulk reader that must keep rejected rows, because the Price
 * Comparison expansion reports how many candidates were checked and not
 * verified. It is filtered by `own_variant_id`, so it returns the rows for one
 * product rather than a whole table, and it is never called from a list path.
 *
 * The columns are the list set plus the detail pair, because a product's
 * expansion shows the decision it rests on. `evidence` is reduced to the edition
 * relation exactly as `loadMatches` does, so the two cannot disagree about a
 * row they both return.
 */
export async function loadProductMatches(supabase, variantIds) {
  const ids = [...new Set((variantIds || []).filter(Boolean).map(String))];
  if (!ids.length) return [];
  const rows = await fetchAll(supabase, "product_intel_matches", {
    select: COLS.matchesDetail,
    filters: [["in", "own_variant_id", ids]],
    order: { column: "id" },
  });
  return rows.map(withEditionEvidence);
}

/**
 * One row's `evidence`, reduced to the part a list or an expansion renders.
 *
 * `evidence->edition` comes back as a top-level `edition` key (PostgREST's alias
 * for a jsonb pointer), so the two selected shapes collapse to the same object
 * here. Keeping one mapper means a caller cannot accidentally receive the full
 * JSON on one path and the relation on another.
 */
function withEditionEvidence(row) {
  if (row?.evidence && typeof row.evidence === "object") {
    return { ...row, evidence: row.evidence };
  }
  return { ...row, evidence: row?.edition ? { edition: row.edition } : {} };
}

/**
 * The rows a rule already decided, in NARROW form.
 *
 * The "Decided by rules" view and its two counters need every row a rule
 * touched, and most of those are `rejected` — the 55,548 rows the list loaders
 * no longer download. This reads only the columns those three uses require:
 *
 *   * the list: id, variant, store, offer, state, confidence, reason, detail,
 *     rule and created_at;
 *   * `counts.decided_by_rules`: the same rows, counted;
 *   * `recent_decisions`: `decision_detail` / `reason`, grouped.
 *
 * It deliberately does NOT select `evidence`: the review route hydrates evidence
 * for the page it actually renders, so reading the JSON here would put the
 * largest column on the row back on the wire for tens of thousands of rows. No
 * `review_note` either — a decided row's note is only rendered in the expanded
 * panel, which is part of that same per-page hydration.
 */
export async function loadDecidedMatches(supabase) {
  const rows = await fetchAll(supabase, "product_intel_matches", {
    select:
      "id,own_variant_id,store_id,offer_id,state,confidence,reason,decision_detail,system_rule,created_at,updated_at",
    filters: [
      ["in", "state", ["accepted", "rejected"]],
      ["not", "system_rule", "is", null],
    ],
    order: { column: "id" },
    pageSize: COUNT_PAGE,
  });
  return rows.map((row) => ({ ...row, evidence: {} }));
}

/**
 * The detail fields for the rows a page actually renders.
 *
 * The list loaders no longer carry `review_note`, `decision_detail` or the full
 * `evidence`, because those are read for 50 rows at a time and were previously
 * paid for on every row of a 57,582-row table. This fetches them for the page's
 * ids only.
 *
 * A failed read for one chunk throws, which the route turns into its normal
 * error; an id with no row simply has no entry, and the caller merges `{}`.
 */
export async function hydrateMatchDetailByIds(supabase, ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!unique.length) return {};
  const chunks = [];
  for (let index = 0; index < unique.length; index += 200) {
    chunks.push(unique.slice(index, index + 200));
  }
  const pages = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await supabase
        .from("product_intel_matches")
        .select("id,evidence,review_note,decision_detail")
        .in("id", chunk);
      if (error) throw error;
      return data || [];
    }),
  );
  const byId = {};
  for (const row of pages.flat()) {
    byId[String(row.id)] = {
      evidence: row.evidence || {},
      review_note: row.review_note ?? null,
      decision_detail: row.decision_detail ?? null,
    };
  }
  return byId;
}

export async function loadOffers(supabase) {
  return fetchAll(supabase, "product_intel_offers", { select: COLS.offersList });
}

/**
 * Offers for a set of ids.
 *
 * A 200-id chunk means ~95 requests for a full catalogue, so above a threshold
 * it is cheaper to page the whole table in parallel (17 pages for 16.5k offers)
 * and filter in memory. Both paths return the same rows.
 */
export async function loadOffersByIds(supabase, ids, { wholeTableThreshold = 3000 } = {}) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!unique.length) return [];
  if (unique.length > wholeTableThreshold) {
    const wanted = new Set(unique);
    const all = await loadOffers(supabase);
    return all.filter((offer) => wanted.has(String(offer.id)));
  }
  const chunks = [];
  for (let index = 0; index < unique.length; index += 200) {
    chunks.push(unique.slice(index, index + 200));
  }
  const pages = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await supabase
        .from("product_intel_offers")
        .select(COLS.offers)
        .in("id", chunk);
      if (error) throw error;
      return data || [];
    }),
  );
  return pages.flat();
}

/**
 * The newest change events. Status events have their own cap (none unless asked):
 * thousands can fire on one scan, when every listing's 30 days are up together,
 * and in one shared cap they would push the price changes out.
 */
export async function loadEvents(supabase, { order = "observed_at", limit = 5000, statusLimit = 0 } = {}) {
  const newest = (types, maxRows) =>
    fetchAll(supabase, "product_intel_events", {
      select: COLS.events,
      filters: [["in", "event_type", types]],
      order: { column: order, ascending: false },
      maxRows,
    });
  const [changes, statuses] = await Promise.all([
    newest(CHANGE_EVENT_TYPES, limit),
    statusLimit ? newest([...STATUS_EVENT_TYPES], statusLimit) : [],
  ]);
  if (!statuses.length) return changes;
  return [...changes, ...statuses].sort((left, right) => String(right[order]).localeCompare(String(left[order])));
}

export async function loadScans(supabase, limit = 30) {
  return fetchAll(supabase, "product_intel_scans", {
    order: { column: "created_at", ascending: false },
    maxRows: limit,
    pageSize: Math.min(Math.max(1, Number(limit) || 30), 1000),
  });
}

export async function loadBrandListings(supabase) {
  return fetchAll(supabase, "product_intel_brand_listings");
}

export async function loadBrandAliases(supabase) {
  return ownAliases(await fetchAll(supabase, "product_intel_brand_aliases"));
}

export async function loadExclusionRules(supabase) {
  return ownRules(await fetchAll(supabase, "product_intel_exclusion_rules", {
    filters: [["eq", "is_active", true]],
  }));
}

export function buildStoreHealth(stores, storeScans) {
  const byStore = new Map();
  for (const store of stores) {
    byStore.set(String(store.id), {
      store_id: String(store.id),
      domain: store.domain,
      has_complete_full_scan: false,
      last_successful_full_at: null,
      last_complete_scan: null,
      last_tracked_at: null,
      last_scan: null,
    });
  }
  for (const scan of storeScans || []) {
    const storeId = String(scan.store_id || "");
    const entry = byStore.get(storeId);
    if (!entry) continue;
    const finished = scan.finished_at || scan.updated_at || scan.created_at;
    if (!entry.last_scan || String(finished || "") > String(entry.last_scan.finished_at || entry.last_scan.created_at || "")) {
      entry.last_scan = scan;
    }
    if (String(scan.status) === "complete" && String(scan.scope) === "full_catalogue") {
      entry.has_complete_full_scan = true;
      if (!entry.last_successful_full_at || String(finished) > String(entry.last_successful_full_at)) {
        entry.last_successful_full_at = finished;
      }
      const previous = entry.last_complete_scan;
      if (
        !previous ||
        String(finished) >
          String(previous.finished_at || previous.updated_at || previous.created_at || "")
      ) {
        entry.last_complete_scan = scan;
      }
    }
    if (String(scan.scope) === "tracked" && scan.finished_at) {
      if (!entry.last_tracked_at || String(finished) > String(entry.last_tracked_at)) {
        entry.last_tracked_at = finished;
      }
    }
  }
  return [...byStore.values()];
}

export function matchesByOwn(matches) {
  const map = {};
  for (const match of matches || []) {
    const key = String(match.own_variant_id || "");
    if (!key) continue;
    map[key] = map[key] || [];
    map[key].push(match);
  }
  return map;
}

export function offersById(offers) {
  return Object.fromEntries((offers || []).map((offer) => [String(offer.id), offer]));
}

export function exclusionReasonFor(variant, product, rules = []) {
  if (variant?.manual_exclusion_reason) return variant.manual_exclusion_reason;
  const title = String(product?.title || variant?.title || "");
  const sku = String(variant?.sku || "");
  const price = Number(variant?.effective_price_lkr);
  const currency = String(variant?.currency || "LKR").toUpperCase();
  for (const rule of rules) {
    if (rule.is_active === false) continue;
    const type = String(rule.rule_type || "");
    const pattern = String(rule.pattern || "");
    const reason = String(rule.reason || type || "Excluded");
    if (type === "sku_prefix" && pattern && sku.toUpperCase().startsWith(pattern.toUpperCase())) {
      return reason;
    }
    if ((type === "title_regex" || type === "non_product") && pattern) {
      try {
        if (new RegExp(pattern, "i").test(title)) return reason;
      } catch {
        continue;
      }
    }
    if (type === "zero_price" && (!Number.isFinite(price) || price <= 0)) return reason;
    if (type === "non_lkr" && currency && currency !== "LKR") return reason;
  }
  return null;
}

/** Friendly names for the priority brands, so a matrix never shows a raw key. */
export const PRIORITY_BRAND_LABELS = {
  anua: "Anua",
  arencia: "Arencia",
  aveeno: "Aveeno",
  axisy: "AXIS-Y",
  cantu: "Cantu",
  centella: "Centella",
  centellian24: "Centellian24",
  cerave: "CeraVe",
  cetaphil: "Cetaphil",
  cosrx: "COSRX",
  dralthea: "Dr.Althea",
  garnier: "Garnier",
  glutawhite: "Gluta White",
  jovees: "Jovees",
  keune: "Keune",
  ksecret: "K-Secret",
  larocheposay: "La Roche-Posay",
  loreal: "Loreal",
  medicube: "Medicube",
  mielle: "Mielle",
  neutrogena: "Neutrogena",
  nivea: "Nivea",
  ogx: "OGX",
  olay: "Olay",
  olifair: "Olifair",
  palmers: "Palmers",
  savol: "Savol",
  stives: "St. Ives",
  theordinary: "The Ordinary",
  tresemme: "Tresemme",
  vaseline: "Vaseline",
};

function prettifyKey(brand) {
  return String(brand || "")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function brandLabelFor(brand, offers, products) {
  if (PRIORITY_BRAND_LABELS[brand]) return PRIORITY_BRAND_LABELS[brand];
  const counts = new Map();
  for (const offer of offers || []) {
    if (String(offer.brand_key || "") !== brand) continue;
    const label = String(offer.brand_raw || "").trim();
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  }
  for (const product of products || []) {
    if (String(product.brand_key || "") !== brand) continue;
    const label = String(product.vendor || "").trim();
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  }
  if (counts.size) {
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    // A lowercase single token is a raw key, not a name a reader should see.
    if (/[A-Z]/.test(best) || best.trim().includes(" ")) return best;
  }
  return prettifyKey(brand);
}

function highestConfidence(matches) {
  const accepted = (matches || []).filter((match) => acceptsMatch(match));
  const source = accepted.length ? accepted : (matches || []);
  const order = [
    "confirmed",
    "barcode_verified",
    "name_strong",
    "manufacturer_code",
    "name_medium",
    "name_weak",
    "barcode_conflict",
  ];
  return (
    order.find((confidence) => source.some((match) => String(match.confidence) === confidence)) ||
    "—"
  );
}

function storeMap(stores) {
  return Object.fromEntries((stores || []).map((store) => [String(store.id), store]));
}

function offerView(offer, match, ownVariant, options) {
  const available = availableOffersForRecord([match], { [String(offer.id)]: offer }, options)[0] || null;
  const ourPrice = Number(ownVariant?.effective_price_lkr);
  const offerPrice = Number(offer?.effective_price_lkr);
  const difference = Number.isFinite(ourPrice) && Number.isFinite(offerPrice) ? offerPrice - ourPrice : null;
  const gapPct = difference !== null && ourPrice > 0 ? (difference * 100) / ourPrice : null;
  return {
    id: offer.id,
    store_id: offer.store_id,
    store_domain: options.storeMap?.[String(offer.store_id)]?.domain || "",
    title: offer.title,
    brand_raw: offer.brand_raw,
    sku: offer.sku,
    variant_text: offer.variant_text,
    source_url: offer.source_url,
    // The extractor's image URL, passed through untouched. The browser loads it
    // directly; the server never fetches or stores the image itself.
    image_url: offer.image_url || null,
    regular_price_text: offer.regular_price_text,
    sale_price_text: offer.sale_price_text,
    original_price_text: offer.original_price_text,
    currency: offer.currency,
    price_lkr: offer.price_lkr,
    compare_at_lkr: offer.compare_at_lkr,
    effective_price_lkr: offer.effective_price_lkr,
    stock_state: offer.stock_state,
    stock_source: offer.stock_source,
    country_edition: offer.country_edition,
    edition_relation: match?.evidence?.edition?.relation || null,
    observed_at: offer.observed_at,
    unit_price_lkr: unitPriceLkr(offer.effective_price_lkr, primarySize(offer)),
    difference_lkr: difference,
    difference_pct: gapPct,
    confidence: match?.confidence || "—",
    match_state: match?.state || null,
    reason: match?.reason || null,
    evidence: match?.evidence || {},
    // The saved match behind this price, so a person can go and review it.
    match_id: match?.id || null,
    flags: flagsFor(suspectCodes(ownVariant, offer)),
    available: Boolean(available),
    stale: Boolean(available?.stale),
    removed_at: offer.removed_at,
    status: offerStatus(offer, {
      now: options.statusNow,
      lastFullScanAt: options.lastFullScan?.[String(offer.store_id)],
    }),
    back_in_stock: Boolean(options.backInStock?.has(String(offer.id))),
  };
}

/**
 * The picture a Price Comparison row shows.
 *
 * Our own image first (variant, then product). While our catalogue has no image
 * stored, fall back to a VERIFIED competitor offer's image: a verified match is the
 * same product by the matching rule, so the thumbnail is still correct. An available
 * offer is preferred because its listing is the one most likely to be live. The
 * value is only a URL string; the browser loads it, the server never fetches it.
 * `source` lets the UI say which one it is.
 */
export function pickRowImage(primary, product, offers) {
  const own = primary?.image_url || product?.image_source_url || null;
  if (own) return { url: own, source: "own" };
  const withImage = (offers || []).filter((offer) => offer?.image_url);
  const best = withImage.find((offer) => offer.available) || withImage[0];
  return best ? { url: best.image_url, source: "competitor" } : { url: null, source: null };
}

function variantView(variant, product, matches, offers, options) {
  const available = availableOffersForRecord(matches, offers, options);
  const cheapest = available.length
    ? available.reduce((best, item) => (item.price_lkr < best.price_lkr ? item : best))
    : null;
  const ourPrice = Number(variant.effective_price_lkr);
  const difference = cheapest ? cheapest.price_lkr - ourPrice : null;
  const gapPct = difference !== null && ourPrice > 0 ? (difference * 100) / ourPrice : null;
  const size = primarySize(variant);

  // CHECKPOINT 13 D15.3: the expansion and the row's store counts must come from
  // ONE set of matches. Before this, `offers` carried every match — pending and
  // rejected included — so a row could say "1 of 3 stores" (three stores had SOME
  // listing) while the only *verified* offer was one, and the table the expansion
  // built looked unrelated to the number above it.
  //
  // This page is "Verified only", so a store counts when it has a VERIFIED
  // (accepted) match, and a store is "in stock" when that verified offer is
  // available. Rejected and pending candidates are counted separately and shown
  // as an explicit note, never as an offer row.
  const verified = matches.filter((match) => acceptsMatch(match));
  const verifiedOffers = verified
    .map((match) => {
      const offer = offers[String(match.offer_id)];
      return offer ? offerView(offer, match, variant, options) : null;
    })
    .filter(Boolean);
  const otherCandidates = matches.length - verified.length;

  return {
    id: variant.id,
    sku: variant.sku,
    title: variant.title || product?.title || "",
    variant_text: variant.variant_text,
    size,
    size_text: variant.size_text,
    country_edition: variant.country_edition,
    regular_price_text: variant.regular_price_text,
    sale_price_text: variant.sale_price_text,
    price_lkr: variant.price_lkr,
    compare_at_lkr: variant.compare_at_lkr,
    effective_price_lkr: variant.effective_price_lkr,
    stock_state: variant.stock_state,
    stock_source: variant.stock_source,
    observed_at: variant.observed_at,
    status: options.recordStatus(variant, matches, {
      trustMode: options.trustMode,
      storeHealth: options.storeHealth,
      exclusionReason: options.exclusionReasons[String(variant.id)],
    }).status,
    unit_price_lkr: unitPriceLkr(variant.effective_price_lkr, size),
    offers_available: available.length,
    offers_total: matches.length,
    // How many candidates were checked and not accepted. The UI states this
    // instead of silently dropping them from the count.
    candidates_rejected: otherCandidates,
    cheapest: cheapest
      ? {
          store_id: cheapest.offer.store_id,
          store_domain: options.storeMap?.[String(cheapest.offer.store_id)]?.domain || "",
          price_lkr: cheapest.price_lkr,
          offer_id: cheapest.offer.id,
        }
      : null,
    difference_lkr: difference,
    difference_pct: gapPct,
    confidence: highestConfidence(matches),
    offers: verifiedOffers,
    priority: priorityFor(variant, verified, offers, options),
  };
}

/** A competitor edition we cannot compare says nothing about what we should do. */
function comparableEdition(match) {
  const relation = match?.evidence?.edition?.relation;
  return relation === "same" || relation === "not_stated";
}

/** Our priority for one variant, from its CONFIRMED competitor matches. */
function priorityFor(variant, matches, offersMap, options) {
  const statuses = matches
    .filter((match) => acceptsMatch(match) && comparableEdition(match))
    .map((match) => offersMap[String(match.offer_id)])
    .filter(Boolean)
    .map((offer) =>
      offerStatus(offer, { now: options.statusNow, lastFullScanAt: options.lastFullScan?.[String(offer.store_id)] }),
    );
  return variantPriority(variant, statuses, { now: options.statusNow });
}

function lastFullScanFromHealth(storeHealth = []) {
  return Object.fromEntries(
    storeHealth.map((row) => [String(row.store_id), row.last_successful_full_at || null]),
  );
}

export function buildPriceRows({
  ownProducts = [],
  ownVariants = [],
  matches = [],
  offers = [],
  stores = [],
  storeHealth = [],
  trustMode = "strict",
  exclusionReasons = {},
  now = Date.now(),
}) {
  const productsById = Object.fromEntries(ownProducts.map((product) => [String(product.id), product]));
  const byVariant = matchesByOwn(matches);
  const byOffer = offersById(offers);
  const storesById = storeMap(stores);
  const variantsByProduct = new Map();
  for (const variant of ownVariants) {
    const key = String(variant.own_product_id || "");
    if (!variantsByProduct.has(key)) variantsByProduct.set(key, []);
    variantsByProduct.get(key).push(variant);
  }

  const options = {
    trustMode,
    storeHealth,
    exclusionReasons,
    storeMap: storesById,
    recordStatus,
    statusNow: now,
    lastFullScan: lastFullScanFromHealth(storeHealth),
  };

  const rows = [];
  for (const [productId, variants] of variantsByProduct) {
    const product = productsById[productId] || { id: productId, title: variants[0]?.title || "" };
    const variantViews = variants.map((variant) =>
      variantView(variant, product, byVariant[String(variant.id)] || [], byOffer, options),
    );
    const statuses = variantViews.map((variant) => variant.status);
    let status = "no_comparable_offer";
    if (statuses.every((value) => value === "excluded")) status = "excluded";
    else if (statuses.includes("matched")) status = "matched";
    else if (statuses.includes("could_not_verify")) status = "could_not_verify";

    const allOffers = variantViews.flatMap((variant) => variant.offers);
    const availableOffers = allOffers.filter((offer) => offer.available);
    const cheapest = availableOffers.length
      ? availableOffers.reduce((best, offer) => (offer.effective_price_lkr < best.effective_price_lkr ? offer : best))
      : null;
    const primary = variantViews[0] || {};
    // The raw first variant carries our own image; variantView() does not copy it,
    // so the list payload does not grow by one URL per variant.
    const rowImage = pickRowImage(variants[0], product, allOffers);
    const ourPrice = Number(primary.effective_price_lkr);
    const difference = cheapest ? Number(cheapest.effective_price_lkr) - ourPrice : null;
    const gapPct = difference !== null && ourPrice > 0 ? (difference * 100) / ourPrice : null;
    const brand = String(product.brand_key || "");
    const family = familyKey({ brand, title: product.title });
    const positions = new Set();
    for (const offer of availableOffers) {
      if (!Number.isFinite(Number(offer.difference_pct))) continue;
      if (Number(offer.difference_pct) < -2) positions.add("competitor_cheaper");
      else if (Number(offer.difference_pct) > 2) positions.add("we_cheapest");
      else positions.add("tie");
    }
    const storeIds = [...new Set(allOffers.map((offer) => String(offer.store_id)))];
    const storesInStock = new Set(
      availableOffers.map((offer) => String(offer.store_id)),
    );
    const stockStates = new Set(variantViews.map((variant) => variant.stock_state).filter(Boolean));
    for (const offer of allOffers) if (offer.stock_state) stockStates.add(offer.stock_state);
    const editions = new Set(allOffers.map((offer) => offer.edition_relation).filter(Boolean));
    const cheaperGaps = availableOffers
      .map((offer) => Number(offer.difference_pct))
      .filter((value) => Number.isFinite(value) && value < 0)
      .map(Math.abs);
    rows.push({
      id: product.id,
      product_id: product.id,
      name: product.title || primary.title,
      brand_key: brand,
      brand: brandLabelFor(brand, allOffers, [product]),
      sku: primary.sku || variants[0]?.sku || "",
      family_key: family,
      our_price: Number.isFinite(ourPrice) ? ourPrice : null,
      our_regular: Number(primary.compare_at_lkr) || Number(primary.price_lkr) || null,
      our_sale: primary.sale_price_text ? Number(primary.price_lkr) : null,
      our_stock: primary.stock_state || "unknown",
      status,
      priority: mostUrgent(variantViews.map((variant) => variant.priority)),
      offers_available: availableOffers.length,
      offers_total: allOffers.length,
      cheapest: cheapest
        ? {
            store_id: cheapest.store_id,
            store_domain: cheapest.store_domain,
            price_lkr: Number(cheapest.effective_price_lkr),
            offer_id: cheapest.id,
            // Present only when flagged, so a clean row costs nothing to send.
            ...(cheapest.flags.length ? { flags: cheapest.flags } : {}),
          }
        : null,
      suspect_matches: allOffers.filter((offer) => offer.flags.length).length,
      difference_lkr: difference,
      gap_pct: gapPct,
      gap_lkr: difference,
      unit_price: {
        ours: primary.unit_price_lkr ?? null,
        competitor: cheapest?.unit_price_lkr ?? null,
      },
      confidence: highestConfidence(
        variants.flatMap((variant) => byVariant[String(variant.id)] || []),
      ),
      positions: [...positions],
      store_ids: storeIds,
      stores_in_stock: [...storesInStock],
      stores_considered: storeHealth.filter((row) => row.has_complete_full_scan).length,
      stock_states: [...stockStates],
      editions: [...editions],
      max_cheaper_gap_pct: cheaperGaps.length ? Math.max(...cheaperGaps) : null,
      // The compact payload carries the size, and the row never set one: the
      // table read `row.size`, got undefined, and printed an em dash for every
      // product whose title states a size. The structured value wins; a title
      // parse is the fallback and is marked so the UI can say it was parsed.
      size: primarySizeValue(primary, product),
      search: normaliseText(`${brand} ${product.title} ${primary.sku || ""} ${product.vendor || ""}`),
      image_url: rowImage.url,
      image_source: rowImage.source,
      variants: variantViews,
    });
  }
  return rows;
}

/**
 * Filter, sort and paginate over every row, but put only the current page's
 * offers in the payload. The full nested offer list was 300+ KB for one page of
 * 50 rows, and the UI never renders anything outside the page.
 */
/** Offers for one product; the shape the expanded row renders. */
export function buildProductOffers({
  product,
  variants = [],
  matches = [],
  offers = [],
  stores = [],
  storeHealth = [],
  trustMode = "strict",
  exclusionReasons = {},
  events = [],
  now = Date.now(),
}) {
  const byVariant = matchesByOwn(matches);
  const byOffer = offersById(offers);
  const options = {
    statusNow: now,
    lastFullScan: lastFullScanFromHealth(storeHealth),
    backInStock: backInStockIds(events, now),
    trustMode,
    storeHealth,
    exclusionReasons,
    storeMap: storeMap(stores),
    recordStatus,
  };
  return {
    product_id: product.id,
    name: product.title,
    variants: variants.map((variant) =>
      variantView(variant, product, byVariant[String(variant.id)] || [], byOffer, options),
    ),
  };
}

export function priceResponse(rows, params, { stores = [] } = {}) {
  const filters = {
    brand: params.get?.("brand") || "",
    store: params.get?.("store") || "",
    status: params.get?.("status") || "",
    priority: params.get?.("priority") || "",
    suspect: params.get?.("suspect") || "",
    position: params.get?.("position") || "",
    stock: params.get?.("stock") || "",
    minGap: params.get?.("minGap") ? Number(params.get("minGap")) : null,
    edition: params.get?.("edition") || "",
    family: params.get?.("family") || "",
    q: params.get?.("q") || "",
  };
  const filtered = filterPriceRows(rows, filters);
  const sorted = sortPriceRows(filtered, params.get?.("sort") || "gap_pct", params.get?.("dir") || "asc");
  const page = paginate(sorted, params.get?.("page") || 1, params.get?.("pageSize") || 50);
  return {
    ...page,
    // Offers are fetched per row on expansion (see /prices/[productId]); the
    // list keeps only what the parent table renders.
    rows: page.rows.map((row) => ({
      ...row,
      variants: (row.variants || []).map((variant) => ({ ...variant, offers: [] })),
    })),
    filter_options: {
      brands: [...new Set(rows.map((row) => row.brand_key))].filter(Boolean).sort(),
      stores: stores.map((store) => ({ id: store.id, domain: store.domain })),
      families: [...new Set(rows.map((row) => row.family_key))].filter(Boolean).sort(),
    },
  };
}

/**
 * The n records where a competitor is cheapest, by percentage gap.
 *
 * One offer per variant is enough to rank a product, so this reads the cheapest
 * available offer directly instead of materialising the whole price table.
 */
function biggestGaps({
  ownProducts,
  ownVariants,
  matches,
  offers,
  storeHealth,
  trustMode,
  exclusionReasons,
  limit = 10,
}) {
  const productsById = Object.fromEntries(ownProducts.map((product) => [String(product.id), product]));
  const byVariant = matchesByOwn(matches);
  const byOffer = offersById(offers);
  const options = { trustMode, storeHealth, exclusionReasons, recordStatus };
  const candidates = [];
  for (const variant of ownVariants) {
    if (exclusionReasons[String(variant.id)]) continue;
    const variantMatches = byVariant[String(variant.id)] || [];
    if (!variantMatches.length) continue;
    const available = availableOffersForRecord(variantMatches, byOffer, options);
    if (!available.length) continue;
    const cheapest = available.reduce((best, item) =>
      item.price_lkr < best.price_lkr ? item : best,
    );
    const ourPrice = Number(variant.effective_price_lkr);
    if (!Number.isFinite(ourPrice) || ourPrice <= 0) continue;
    const gapPct = ((cheapest.price_lkr - ourPrice) * 100) / ourPrice;
    if (!Number.isFinite(gapPct) || gapPct >= 0) continue;
    const product = productsById[String(variant.own_product_id)] || {};
    const size = primarySize(variant);
    candidates.push({
      id: variant.id,
      product_id: variant.own_product_id,
      name: product.title || variant.title || "",
      brand: product.vendor || product.brand_key || "",
      brand_key: product.brand_key || "",
      sku: variant.sku || "",
      size,
      our_price: ourPrice,
      cheapest: {
        store_id: cheapest.offer.store_id,
        store_domain: cheapest.offer.store_domain,
        price_lkr: cheapest.price_lkr,
        offer_id: cheapest.offer.id,
      },
      difference_lkr: cheapest.price_lkr - ourPrice,
      gap_pct: gapPct,
      unit_price: {
        ours: unitPriceLkr(ourPrice, size),
        competitor: unitPriceLkr(cheapest.price_lkr, primarySize(cheapest.offer)),
      },
    });
  }
  return candidates.sort((left, right) => left.gap_pct - right.gap_pct).slice(0, limit);
}

export function buildOverview({
  ownProducts,
  ownVariants,
  matches,
  offers,
  stores,
  storeHealth,
  events,
  exclusionReasons,
  trustMode,
}) {
  const kpis = computeKpis(ownVariants, matchesByOwn(matches), offersById(offers), {
    trustMode,
    storeHealth,
    storeIds: stores.map((store) => String(store.id)),
    exclusionReasons,
    allMatches: matches,
  });
  const storeDomains = Object.fromEntries(stores.map((store) => [String(store.id), store.domain]));
  // Only the ten biggest gaps are shown, so the overview walks variants once
  // instead of building every parent price row first.
  const gaps = biggestGaps({
    ownProducts,
    ownVariants,
    matches,
    offers,
    storeHealth,
    trustMode,
    exclusionReasons,
    limit: 10,
  });
  const offerById = offersById(offers);
  const changes = [...(events || [])]
    .filter((event) => !STATUS_EVENT_TYPES.has(event.event_type))
    .sort((left, right) => String(right.observed_at).localeCompare(String(left.observed_at)))
    .slice(0, 10)
    .map((event) => ({
      ...event,
      offer_title: offerById[String(event.offer_id)]?.title || null,
      store_domain: storeDomains[String(event.store_id)] || "",
    }));
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  const storeBars = (kpis.store_bars || []).map((bar) => ({
    ...bar,
    domain: storeDomains[bar.store_id] || "",
  }));
  return {
    trust_mode: kpis.trust_mode,
    kpis,
    scan_health: stores.map((store) => ({
      store_id: String(store.id),
      domain: store.domain,
      display_name: store.display_name,
      latest: healthById[String(store.id)]?.last_scan || null,
      has_complete_full_scan: Boolean(healthById[String(store.id)]?.has_complete_full_scan),
      last_successful_full_at: healthById[String(store.id)]?.last_successful_full_at || null,
    })),
    store_bars: storeBars,
    // Which stores the numbers actually rest on, and how the matches under
    // them were verified. Both come from the persisted match rows, so they can
    // never claim more than the data supports.
    verification: {
      ...kpis.verification,
      stores: (kpis.store_bars || [])
        .filter((bar) => (bar.verified || 0) > 0)
        .map((bar) => ({ store_id: bar.store_id, domain: storeDomains[bar.store_id] || "", verified: bar.verified }))
        .sort((left, right) => right.verified - left.verified),
    },
    biggest_gaps: gaps,
    latest_changes: changes,
    data_quality: {
      excluded_by_reason: Object.entries(
        Object.values(exclusionReasons).reduce((counts, reason) => {
          counts[reason] = (counts[reason] || 0) + 1;
          return counts;
        }, {}),
      ).map(([reason, count]) => ({ reason, count })),
      could_not_verify_by_cause: Object.entries(kpis.causes || {}).map(([cause, count]) => ({ cause, count })),
      edition_unverified: matches.filter(
        (match) => String(match?.evidence?.edition?.relation || "") === "unverified",
      ).length,
      stores_not_complete: storeHealth.filter((row) => !row.has_complete_full_scan).length,
    },
  };
}

export function buildBrandMatrix({
  ownProducts = [],
  ownVariants = [],
  offers = [],
  stores = [],
  storeHealth = [],
  listings = [],
  brandKeyFilter = null,
}) {
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  const ownBrands = new Set(ownVariants.map((variant) => String(variant.brand_key || "")).filter(Boolean));
  const offersByBrand = new Map();
  for (const offer of offers) {
    const key = String(offer.brand_key || "");
    if (!key) continue;
    if (!offersByBrand.has(key)) offersByBrand.set(key, []);
    offersByBrand.get(key).push(offer);
  }
  const brandKeys = new Set([...ownBrands, ...offersByBrand.keys()]);
  if (brandKeyFilter) brandKeys.add(brandKeyFilter);
  // CHECKPOINT 11C: a quantity token ("12pcs", "1pc"), a store name or a generic
  // word is not a brand. New ingests already drop them (C.1), but five pre-C.1
  // rows still carry the raw key, and they sorted to the TOP of the matrix purely
  // because "12pcs" sorts before "Anua". They are excluded here at read time, so
  // no row is rewritten and the fix also covers any row written by older code.
  //
  // CHECKPOINT 14 D14.3: the STORE-name check is now data-driven from the
  // registered stores. A vendor field that fell back to our own store ("Cosmetics.lk")
  // is a vendor, not a brand, and it showed here with 0 offers and 0 stores.
  const storeKeys = storeNameKeys(stores);
  // A lookup so the competitor-only count below can tell our store from theirs
  // without a nested scan per offer.
  const storeById = Object.fromEntries(
    (stores || []).map((store) => [String(store.id), store]),
  );
  const excludedStoreKeys = [];
  const isBrandKey = (key) => {
    const value = String(key || "").trim();
    if (!value) return false;
    if (NON_BRAND_KEY_RE.test(value)) return false;
    if (GENERIC_BRAND_WORDS.has(value)) return false;
    if (storeVendorKey(value, storeKeys)) {
      excludedStoreKeys.push(value);
      return false;
    }
    return true;
  };
  for (const key of [...brandKeys]) {
    if (!isBrandKey(key)) brandKeys.delete(key);
  }
  const listingSet = new Set(listings.map((row) => `${row.store_id}:${row.brand_key}`));
  const rows = [];
  // CHECKPOINT 14 D14.3: a row whose KEY is not a brand is covered above, but the
  // real defect the owner saw was different. Four own products carry a TOPIC word
  // as their brand_key ("dryness", "hyperpigmentation", "beautyconsultation",
  // "uneven") and the vendor on those products is "Cosmetics.lk", so the LABEL
  // resolved to our own store name and the table showed "Cosmetics.lk" four times
  // with 0 offers and 0 stores.
  //
  // So the decision is made on the LABEL, which is what a reader actually sees,
  // and it is data-driven from the registered store list. Nothing is rewritten:
  // the product stays in the catalogue, its brand_key is untouched, and only the
  // Brand Presence row is dropped, replaced by one counted footnote.
  //
  // There are TWO ways a row can be a store name, and both must be counted:
  //   1. its KEY is the store (caught above by isBrandKey), and
  //   2. its LABEL resolves to the store (the real defect: a topic-word key whose
  //      vendor is "Cosmetics.lk").
  const droppedStoreLabels = excludedStoreKeys.map((key) => ({ brand_key: key, label: key }));
  let droppedStoreProducts = excludedStoreKeys.reduce(
    (total, key) =>
      total + ownVariants.filter((variant) => String(variant.brand_key || "") === key).length,
    0,
  );
  for (const brand of [...brandKeys].sort()) {
    const brandOffers = offersByBrand.get(brand) || [];
    const carried = ownBrands.has(brand);
    const label = brandLabelFor(brand, brandOffers, ownProducts);
    if (isStoreName(label, storeKeys)) {
      droppedStoreLabels.push({ brand_key: brand, label });
      // How many of OUR products sit behind that row, for the footnote.
      droppedStoreProducts += ownVariants.filter(
        (variant) => String(variant.brand_key || "") === brand,
      ).length;
      continue;
    }
    const cells = {};
    for (const store of stores) {
      const storeOffers = brandOffers.filter((offer) => String(offer.store_id) === String(store.id));
      if (storeOffers.length) {
        cells[String(store.id)] = {
          state: "products_found",
          count: storeOffers.length,
          available_count: storeOffers.filter(
            (offer) => offer.stock_state === "in_stock" && Number(offer.effective_price_lkr) > 0,
          ).length,
        };
      } else if (listingSet.has(`${store.id}:${brand}`)) {
        cells[String(store.id)] = { state: "brand_page_only", count: 0, available_count: 0 };
      } else {
        const health = healthById[String(store.id)];
        const reliable = ["vendor", "brand_taxonomy", "jsonld_brand"].includes(String(store.brand_source));
        cells[String(store.id)] = {
          state: health?.has_complete_full_scan && reliable ? "not_detected" : "could_not_verify",
          count: 0,
          available_count: 0,
        };
      }
    }
    // CHECKPOINT 15 A2: "competitor presence" is what the default view sorts and
    // groups by. `stores_carrying` counts EVERY store that lists the brand, OURS
    // included, so a brand we stock and no competitor does scores 1 and would have
    // appeared in the default view. The owner's default is "carried by at least one
    // COMPETITOR store", so the competitor-only count is computed here, once, from
    // the same cells the matrix renders.
    const competitorStores = new Set(
      brandOffers
        .filter((offer) => !storeById?.[String(offer.store_id || "")]?.is_own)
        .map((offer) => String(offer.store_id || ""))
        .filter(Boolean),
    ).size;
    rows.push({
      brand_key: brand,
      label,
      carried,
      cells,
      stores_carrying: new Set(
        brandOffers.map((offer) => String(offer.store_id || "")).filter(Boolean),
      ).size,
      competitor_stores_carrying: competitorStores,
      total_products: brandOffers.length,
      total_available: brandOffers.filter(
        (offer) => offer.stock_state === "in_stock" && Number(offer.effective_price_lkr) > 0,
      ).length,
    });
  }
  // The matrix is an array for every existing caller, so the exclusions ride on it
  // as a non-enumerable property: `rows.length` and `.map` keep working unchanged,
  // and the route can still report what was dropped.
  Object.defineProperty(rows, "store_brand_exclusions", {
    value: {
      keys: droppedStoreLabels.map((item) => item.brand_key).sort(),
      labels: [...new Set(droppedStoreLabels.map((item) => item.label))].sort(),
      products: droppedStoreProducts,
      by_key: droppedStoreLabels.sort((a, b) => a.brand_key.localeCompare(b.brand_key)),
    },
    enumerable: false,
  });
  return rows;
}

export function brandDetail({ brandKeyFilter, offers = [], stores = [], storeHealth = [] }) {
  const storesById = storeMap(stores);
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  const byStore = new Map();
  for (const offer of offers) {
    if (String(offer.brand_key || "") !== brandKeyFilter) continue;
    const storeId = String(offer.store_id || "");
    if (!byStore.has(storeId)) byStore.set(storeId, []);
    byStore.get(storeId).push({
      id: offer.id,
      title: offer.title,
      variant_text: offer.variant_text,
      regular_price_text: offer.regular_price_text,
      sale_price_text: offer.sale_price_text,
      effective_price_lkr: offer.effective_price_lkr,
      currency: offer.currency,
      stock_state: offer.stock_state,
      source_url: offer.source_url,
      observed_at: offer.observed_at,
    });
  }
  const rows = [...byStore.entries()].map(([storeId, products]) => {
    const health = healthById[storeId];
    let marker = null;
    if (!health?.has_complete_full_scan) marker = "Not scanned";
    else if (health?.is_partial) marker = "Partial scan";
    return {
      store_id: storeId,
      store_domain: storesById[storeId]?.domain || "",
      is_own: Boolean(storesById[storeId]?.is_own),
      marker,
      products: products.sort((left, right) => String(left.title).localeCompare(String(right.title))),
    };
  });
  // Ranked by product count, most first: the question is "who carries this
  // brand widest", so the order is the answer and the index + 1 is our rank.
  return rows.sort((left, right) => right.products.length - left.products.length);
}

export function buildChanges({
  events = [],
  offers = [],
  matches = [],
  stores = [],
  storeScans = [],
  ownVariants = [],
  offerId = null,
  now = Date.now(),
}) {
  const offerById = offersById(offers);
  const storesById = storeMap(stores);
  const matchedOffers = new Set(
    matches.filter((match) => acceptsMatch(match)).map((match) => String(match.offer_id)),
  );
  const snapshotByStore = {};
  for (const scan of storeScans) {
    if (String(scan.status) === "complete" && String(scan.scope) === "full_catalogue") {
      snapshotByStore[String(scan.store_id)] = (snapshotByStore[String(scan.store_id)] || 0) + 1;
    }
  }
  const lastFullScan = lastFullScanByStore(storeScans);
  // The priority of each of our products that a changed listing is matched to.
  const priorityByOffer = new Map();
  const variantsById = Object.fromEntries(ownVariants.map((variant) => [String(variant.id), variant]));
  for (const [variantId, list] of Object.entries(matchesByOwn(matches))) {
    const variant = variantsById[variantId];
    if (!variant) continue;
    const priority = priorityFor(variant, list, offerById, { statusNow: now, lastFullScan });
    for (const match of list) {
      if (!acceptsMatch(match)) continue;
      const key = String(match.offer_id);
      const current = priorityByOffer.get(key);
      priorityByOffer.set(key, current ? mostUrgent([current, priority]) : priority);
    }
  }
  const selected = offerId ? events.filter((event) => String(event.offer_id) === String(offerId)) : events;
  return selected.map((event) => {
    const offer = offerById[String(event.offer_id)] || {};
    // The join is the product name. A stored event can outlive its offer row,
    // and an empty cell reads as a rendering bug, so a truly missing name says
    // so instead of going blank.
    const title = offer.title || event.offer_title || "";
    return {
      ...event,
      event_type: event.event_type,
      store_domain: storesById[String(event.store_id)]?.domain || "",
      brand_key: offer.brand_key || "",
      title: title || "Unknown product",
      source_url: offer.source_url || "",
      // CHECKPOINT 16 (follow-up): the row thumbnail. PriceChangesTab renders
      // <ProductThumb url={row.image_url}>, but this row never copied the field, so
      // every Price Changes row fell back to initials while the Price Comparison rows
      // showed pictures. `COLS.offers` already selects image_url, and this route
      // returns rows directly with no compact payload or snapshot, so a plain copy is
      // all that is needed — no column change and no schema bump.
      image_url: offer.image_url || null,
      matched: matchedOffers.has(String(event.offer_id)),
      // The stock words a reader sees, taken from the event's own snapshots so
      // the transition is the one that actually happened.
      previous_stock: event.previous_value?.stock || "",
      current_stock: event.current_value?.stock || "",
      stock_state: offer.stock_state || "",
      their_status: offer.id
        ? offerStatus(offer, { now, lastFullScanAt: lastFullScan[String(event.store_id)] })
        : null,
      // Only a listing confirmed as one of our products has a priority.
      priority: priorityByOffer.get(String(event.offer_id)) || null,
      snapshot_count: snapshotByStore[String(event.store_id)] || 0,
      search: normaliseText(`${title} ${storesById[String(event.store_id)]?.domain || ""}`),
    };
  });
}

/**
 * Review rows for the given matches. Callers that paginate pass only the page
 * of matches, so the heavy per-row join runs for 50 rows, not 12,000.
 */
export function buildReviewQueue({
  matches = [],
  ownVariants = [],
  ownProducts = [],
  offers = [],
  stores = [],
  includeEvidence = true,
  includeDecided = false,
  // One match opened by id is shown whatever its state.
  anyState = false,
}) {
  const variantsById = Object.fromEntries(ownVariants.map((variant) => [String(variant.id), variant]));
  const productsById = Object.fromEntries(ownProducts.map((product) => [String(product.id), product]));
  const offersMap = offersById(offers);
  const storesById = storeMap(stores);
  const rows = [];
  for (const match of matches) {
    const state = String(match.state || "");
    // The pending queue shows candidates; the "decided by rules" view shows the
    // rows an automatic rule already decided.
    const wanted = includeDecided
      ? Boolean(match.system_rule) && !match.system_undone_at
      : state === "pending";
    if (!wanted && !anyState) continue;
    const variant = variantsById[String(match.own_variant_id)] || {};
    const product = productsById[String(variant.own_product_id)] || {};
    const offer = offersMap[String(match.offer_id)] || {};
    rows.push({
      id: match.id,
      // The queue groups by the precise cause, which is what a person acts on.
      // A pre-045 row has none and keeps its legacy reason.
      reason: match.decision_detail || match.reason,
      // Kept separately so the UI can tell a guard/routing row from a legacy one.
      decision_detail: match.decision_detail || null,
      legacy_reason: match.reason,
      confidence: match.confidence,
      state: match.state,
      system_rule: match.system_rule || null,
      // Who decided this row, in words. A rule decision is always "System" and
      // never a person, even though reviewer_id holds an all-zero sentinel.
      decided_by: match.system_rule ? "System" : match.reviewed_by ? "A reviewer" : null,
      review_note: match.review_note || null,
      decided_at: match.reviewed_at || match.updated_at || null,
      created_at: match.created_at,
      evidence: includeEvidence ? match.evidence || {} : {},
      barcode_conflict: String(match.confidence) === "barcode_conflict",
      flags: flagsFor(suspectCodes(variant, offer)),
      own_variant_id: match.own_variant_id,
      our_title: product.title || variant.title || "",
      our_sku: variant.sku || "",
      our_size: primarySize(variant),
      // Image URLs only; the browser loads them, never the server.
      our_image_url: variant.image_url || null,
      our_price: variant.effective_price_lkr,
      our_regular: variant.compare_at_lkr,
      our_sale: variant.sale_price_text ? variant.price_lkr : null,
      our_currency: variant.currency,
      offer_id: match.offer_id,
      offer_title: offer.title || "",
      offer_url: offer.source_url || "",
      offer_size: primarySize(offer),
      offer_image_url: offer.image_url || null,
      store_id: match.store_id,
      store_domain: storesById[String(match.store_id)]?.domain || "",
      offer_price: offer.effective_price_lkr,
      offer_regular: offer.compare_at_lkr,
      offer_sale: offer.sale_price_text ? offer.price_lkr : null,
      offer_currency: offer.currency,
      offer_stock: offer.stock_state,
      observed_at: offer.observed_at,
      country_edition: offer.country_edition,
    });
  }
  return rows;
}

export function buildStoresView({
  stores = [],
  storeHealth = [],
  scans = [],
  storeScans = [],
  jobs = [],
  checkpoints = [],
}) {
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  // "Scan all" and "Rescan failed or partial" must skip a store whose cooldown
  // has not elapsed. The cooldown lives on the job's details JSONB, so the row
  // carries the absolute ISO time and the raw retry facts.
  const rateLimits = rateLimitsByStore(jobs);
  // The same JSONB column carries how each store's pages were retrieved.
  const brightData = brightDataByStore(jobs);
  // The resume cursor per store, already shaped with the freshness window.
  const checkpointsByStore = latestFeedCheckpointsByStore(checkpoints);
  const storeRows = stores.map((store) => {
    const health = healthById[String(store.id)] || {};
    const latest = health.last_scan || null;
    const rateLimit = rateLimits[String(store.id)] || null;
    const checkpoint = checkpointsByStore[String(store.id)] || null;
    return {
      id: store.id,
      domain: store.domain,
      display_name: store.display_name,
      is_own: store.is_own,
      // CHECKPOINT 13 D15.4: the header's competitor count is "enabled, not our
      // own". Without this field the count could not tell a disabled store from an
      // enabled one, and would silently count every row.
      is_enabled: store.is_enabled !== false,
      // Non-direct: still scanned and listed, never part of a calculation ("Reference only").
      counts_in_analysis: store.counts_in_analysis !== false,
      // A store added from Settings that could not be read yet; the note says why.
      needs_setup: /^(Needs setup|Pending)/i.test(String(store.notes || "")),
      setup_note: /^(Needs setup|Pending)/i.test(String(store.notes || "")) ? String(store.notes) : null,
      platform: store.platform,
      extraction_route: store.extraction_route,
      brand_source: store.brand_source,
      barcode_source: store.barcode_source,
      stock_source: store.stock_source,
      apify_fallback_enabled: Boolean(store.apify_fallback_enabled),
      health,
      latest,
      // Counts and expected totals come from the last COMPLETE full scan. A
      // blocked or partial run (796 of 4,072) must not replace them.
      last_complete: health.last_complete_scan || null,
      last_successful_full_at: health.last_successful_full_at || null,
      last_tracked_at: health.last_tracked_at || null,
      products: latest?.records_read ?? null,
      rate_limited_until: rateLimit?.retry_at || null,
      rate_limit: rateLimit
        ? {
            host: rateLimit.host,
            retry_after_sec: rateLimit.retry_after_sec,
            retry_at: rateLimit.retry_at,
            request_ordinal: rateLimit.request_ordinal,
            host_elapsed_sec: rateLimit.host_elapsed_sec,
            pages_read: rateLimit.pages_read,
          }
        : null,
      coverage: latest?.expected_records
        ? {
            read: latest.records_read,
            expected: latest.expected_records,
            pct: Math.round((Number(latest.records_read || 0) * 100) / Number(latest.expected_records)),
          }
        : null,
      // The resume cursor for a blocked feed scan, so the popup can say
      // "Resumes from page N · X pages saved"; `rateLimit.js` decides whether it
      // is still fresh enough to show.
      feed_checkpoint: checkpoint || null,
      // Retrieval method per page, credits spent and the budget left. Null when
      // this store made no Bright Data request.
      brightdata: brightData[String(store.id)] || null,
      price_parse_rate: latest?.price_parse_rate ?? null,
      duration_sec: latest?.duration_sec ?? null,
      cost_usd: Number(latest?.cost_usd || 0),
      request_count: latest?.request_count ?? null,
      errors: latest?.errors || [],
      error_class: latest?.error_class || null,
      note: latest?.note || null,
    };
  });
  const storesById = Object.fromEntries(stores.map((store) => [String(store.id), store]));
  const scanRows = scans.map((scan) => {
    const rows = storeScans.filter((row) => String(row.scan_id) === String(scan.id));
    return {
      ...scan,
      stores: rows.map((row) => ({
        ...row,
        domain: storesById[String(row.store_id)]?.domain || "",
      })),
      duration_sec: rows.reduce((total, row) => total + Number(row.duration_sec || 0), 0),
      request_count: rows.reduce((total, row) => total + Number(row.request_count || 0), 0),
      cost_usd: rows.reduce((total, row) => total + Number(row.cost_usd || 0), 0),
      errors: rows.reduce((total, row) => total + (row.errors?.length || 0), 0),
    };
  });
  return { stores: storeRows, scans: scanRows };
}

export function buildReviewResponse(rows, params) {
  const reason = params.get?.("reason") || "";
  const q = params.get?.("q") || "";
  const filtered = filterReviewRows(rows, { reason, q });
  const page = paginate(filtered, params.get?.("page") || 1, params.get?.pageSize || 50);
  return {
    ...page,
    rows: page.rows,
    filter_options: {
      reasons: [...new Set(rows.map((row) => row.reason))].filter(Boolean),
    },
  };
}

const PERIOD_DAYS = { "24h": 1, "7d": 7, "30d": 30 };

/** With no dates chosen, the period button that shows as selected still applies. */
function periodStart(params, now) {
  const range = params.get?.("range") || "30d";
  if (range === "custom") return "";
  return new Date(now - (PERIOD_DAYS[range] || 30) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function buildChangesResponse(rows, params, { now = Date.now() } = {}) {
  const filters = {
    event: params.get?.("event") || "",
    store: params.get?.("store") || "",
    brand: params.get?.("brand") || "",
    from: params.get?.("from") || (params.get?.("to") ? "" : periodStart(params, now)),
    to: params.get?.("to") || "",
    matchedOnly: params.get?.("matchedOnly") === "1",
    q: params.get?.("q") || "",
    priority: params.get?.("priority") || "",
    theirStatus: params.get?.("theirStatus") || "",
  };
  const filtered = filterChangeRows(rows, filters);
  const page = paginate(filtered, params.get?.("page") || 1, params.get?.pageSize || 50);
  // Counts for the summary chips. They cover the rows in the requested window
  // BEFORE the event filter, so a chip states how many events it would show
  // rather than always showing its own filtered total.
  const windowed = filterChangeRows(rows, { ...filters, event: "" });
  const eventCounts = {};
  for (const row of windowed) {
    eventCounts[row.event_type] = (eventCounts[row.event_type] || 0) + 1;
  }
  return {
    ...page,
    rows: page.rows,
    total: filtered.length,
    event_counts: eventCounts,
    filter_options: {
      events: [...new Set(rows.map((row) => row.event_type))].filter(Boolean),
      stores: Object.values(
        rows.reduce((result, row) => {
          if (row.store_id) {
            result[String(row.store_id)] = { id: row.store_id, domain: row.store_domain || "" };
          }
          return result;
        }, {}),
      ).sort((left, right) => String(left.domain).localeCompare(String(right.domain))),
      brands: [...new Set(rows.map((row) => row.brand_key))].filter(Boolean).sort(),
    },
  };
}

export function buildBrandResponse(rows, params, { stores = [], priorityBrands = [] } = {}) {
  const filters = {
    q: params.get?.("q") || "",
    // Brand Presence is about the brands we sell; the others are never listed.
    carried: "yes",
    store: params.get?.("store") || "",
    state: params.get?.("state") || "",
    group: params.get?.("group") || "competitor",
    sort: params.get?.("sort") || "",
    dir: params.get?.("dir") || "",
  };
  // CHECKPOINT 15 A2: the group is applied BEFORE the user's filters, so the two
  // sets are disjoint and the collapsed group's count is stable as filters change.
  //
  // The collapsed group is NOT searched across. The owner asked for it to be
  // "still searchable", and it is: the search box keeps its query, and setting
  // `group=all` searches every brand including the ones in the group. Loading all
  // 855 rows on every request to search them in the browser is not an option — the
  // cells alone make the payload ~1.5 MB — so the server pages the searched set.
  const ours = rows.filter((row) => row.carried);
  const grouped = brandGroupRows(ours, filters.group);
  const filtered = filterBrandRows(grouped, filters);
  // The page size is a real query parameter; `params.pageSize` is a property of the
  // URLSearchParams prototype, not a value, so it must be read with get().
  const pageSize = Math.min(200, Math.max(10, Number(params.get?.("pageSize")) || 50));
  const page = paginate(filtered, params.get?.("page") || 1, pageSize);
  const competitorRows = ours.filter((row) => hasCompetitorPresence(row));
  return {
    ...page,
    rows: page.rows,
    total: filtered.length,
    group: filters.group,
    // The counts the header and the collapsed group need, measured on the SAME
    // rows the table is built from.
    group_counts: {
      competitor: competitorRows.length,
      none: ours.length - competitorRows.length,
      all: ours.length,
    },
    sort: filters.sort || "",
    dir: filters.dir || "",
    priority_brands: priorityBrands,
    filter_options: {
      stores: stores.map((store) => ({
        id: store.id,
        domain: store.domain,
        is_own: Boolean(store.is_own),
      })),
      states: [...new Set(rows.flatMap((row) => Object.values(row.cells || {}).map((cell) => cell.state)))].sort(),
    },
  };
}

// --- CHECKPOINT 12 G: the Dashboard section payload -------------------------

/**
 * The Sri Lanka "as of" label. The Dashboard shows times in Asia/Colombo, so this
 * section matches it rather than using the viewer timezone.
 */
export function sriLankaAsOf(iso) {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Colombo",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

function median(values) {
  const clean = (values || []).filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

/**
 * Build the Dashboard section.
 *
 * Every block is derived from ACCEPTED matches only, so an unverified pair can
 * never reach the Dashboard, and none of the four blocks can render an id.
 */
export function buildDashboardSection({
  stores = [],
  storeHealth = [],
  ownVariants = [],
  priorityBrands = [],
  matches = [],
  offers = [],
  events = [],
  eventOffers = [],
} = {}) {
  const storeById = Object.fromEntries(stores.map((store) => [String(store.id), store]));
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  const offerById = Object.fromEntries(offers.map((offer) => [String(offer.id), offer]));
  const variantById = Object.fromEntries(ownVariants.map((variant) => [String(variant.id), variant]));
  const eventOfferById = Object.fromEntries(eventOffers.map((offer) => [String(offer.id), offer]));

  const rows = [];
  let excludedGapPairs = 0;
  for (const match of matches) {
    const variant = variantById[String(match.own_variant_id)];
    const offer = offerById[String(match.offer_id)];
    if (!variant || !offer) continue;
    const ourPrice = Number(variant.effective_price_lkr);
    const theirPrice = Number(offer.effective_price_lkr);
    if (!Number.isFinite(ourPrice) || !Number.isFinite(theirPrice) || ourPrice <= 0 || theirPrice <= 0) {
      continue;
    }
    rows.push({
      our_title: variant.title,
      their_title: offer.title,
      store_domain: storeById[String(match.store_id)]?.domain || "",
      store_id: String(match.store_id),
      our_price: ourPrice,
      their_price: theirPrice,
      gap_pct: ((theirPrice - ourPrice) * 100) / ourPrice,
      gap_lkr: theirPrice - ourPrice,
      in_stock: String(offer.stock_state) === "in_stock",
      brand_key: variant.brand_key || offer.brand_key || "",
      // CHECKPOINT 14 D14.1b: a bundle or a pack-priced listing is a real match
      // but not a real GAP. The pair stays matched and stays in Price Comparison;
      // it only stops being counted as how far a competitor sits from our price.
      gap_eligible: gapEligibility({
        ourTitle: variant.title,
        theirTitle: offer.title,
        ourPrice,
        theirPrice,
      }).excluded
        ? false
        : true,
    });
  }
  for (const row of rows) if (!row.gap_eligible && row.in_stock) excludedGapPairs += 1;
  // Everything below that describes a GAP uses eligible pairs only; everything
  // that describes a BRAND or a STORE'S BREADTH uses every pair, which is correct.
  const gapRows = rows.filter((row) => row.gap_eligible);

  // (a) Biggest gaps, top 5. Only in-stock, already-accepted pairs reach here,
  // so Review Queue rows and unverified gaps can never appear.
  const gaps = gapRows
    .filter((row) => row.in_stock)
    .slice()
    .sort((left, right) => Math.abs(right.gap_pct) - Math.abs(left.gap_pct))
    .slice(0, 5)
    .map((row) => ({
      product: row.our_title,
      store: row.store_domain,
      our_price: row.our_price,
      their_price: row.their_price,
      gap_pct: Math.round(row.gap_pct * 10) / 10,
      gap_lkr: Math.round(row.gap_lkr),
    }));

  // (b) Latest changes, top 6, product names only.
  const changes = events
    .slice()
    .sort((left, right) => String(right.observed_at).localeCompare(String(left.observed_at)))
    .slice(0, 6)
    .map((event) => {
      const offer = eventOfferById[String(event.offer_id)] || {};
      return {
        product: offer.title || event.title || "Unknown product",
        store: storeById[String(event.store_id)]?.domain || "",
        change: String(event.event_type || "").replaceAll("_", " "),
        at: sriLankaAsOf(event.observed_at),
      };
    });

  // (c) Brand ranking, PRIORITY brands only, with our rank and product count.
  const priorityKeys = new Set(
    (priorityBrands || [])
      .map((brand) => String(brand.key || brand.brand_key || brand))
      .filter(Boolean),
  );
  // D14.3: the same store-name exclusion the Brand Presence table applies. A brand
  // key that is really a registered store (or whose label resolves to one) is not a
  // competitor brand, so it cannot appear in this ranking either. The priority list
  // is keyed by brand_key, so a store key simply fails the membership test below.
  const ownStoreId = Object.keys(storeById).find((id) => storeById[id]?.is_own) || null;
  const ownStoreDomain = ownStoreId ? storeById[ownStoreId]?.domain || "" : "";
  const brandStores = new Map();
  for (const row of rows) {
    if (!priorityKeys.has(row.brand_key)) continue;
    if (!brandStores.has(row.brand_key)) brandStores.set(row.brand_key, new Map());
    const perStore = brandStores.get(row.brand_key);
    const current = perStore.get(row.store_id) || { total: 0, in_stock: 0, domain: row.store_domain };
    current.total += 1;
    if (row.in_stock) current.in_stock += 1;
    perStore.set(row.store_id, current);
  }
  // CHECKPOINT 13: our own store never appears in `rows`, because a match joins a
  // competitor offer to one of OUR variants — we do not match against ourselves.
  // So our product count and our rank have to come from our OWN catalogue, or
  // every brand would report "our rank: null, 0 products", which is exactly what
  // the real data showed.
  const ownByBrand = new Map();
  for (const variant of ownVariants) {
    const key = String(variant.brand_key || "");
    if (!key || !priorityKeys.has(key)) continue;
    const current = ownByBrand.get(key) || { total: 0, in_stock: 0 };
    current.total += 1;
    if (String(variant.stock_state || "") === "in_stock") current.in_stock += 1;
    ownByBrand.set(key, current);
  }
  const brands = [...brandStores.entries()].map(([brand, perStore]) => {
    const ranked = [...perStore.entries()]
      .map(([storeId, value]) => ({
        store: value.domain,
        in_stock: value.in_stock,
        out_of_stock: value.total - value.in_stock,
        total: value.total,
        partial_scan: !healthById[storeId]?.has_complete_full_scan,
        is_ours: false,
      }))
      .sort((left, right) => right.total - left.total);
    // Our own row, measured from our catalogue, marked so the UI can highlight it.
    const ours = ownByBrand.get(brand);
    const oursRow = ours
      ? {
          store: ownStoreDomain || "ours",
          in_stock: ours.in_stock,
          out_of_stock: ours.total - ours.in_stock,
          total: ours.total,
          partial_scan: false,
          is_ours: true,
        }
      : null;
    // Rank by product count across every store that carries the brand, us
    // included. Ties keep our row directly after the equal-count competitor, so
    // the number is stable.
    const ordered = oursRow
      ? [...ranked.filter((row) => row.total > oursRow.total), oursRow, ...ranked.filter((row) => row.total <= oursRow.total)]
      : ranked;
    const ourRank = oursRow ? ordered.findIndex((row) => row.is_ours) + 1 : null;
    return {
      brand,
      our_rank: ourRank,
      stores_carrying: ordered.length,
      our_products: ours?.total ?? 0,
      stores: ordered,
    };
  });
  brands.sort(
    (left, right) =>
      (left.our_rank ?? 999) - (right.our_rank ?? 999) || right.our_products - left.our_products,
  );

  // (d) Median gap by store, with its sample size. Stores below the minimum are
  // hidden rather than drawn as a noisy bar.
  //
  // D14.1b: this uses the ELIGIBLE pairs. A store's median is the distance from our
  // price for the same product, so a bundle or a pack-priced listing must not drag
  // it. The pair is still matched and still listed; it simply does not vote here.
  const perStoreGaps = new Map();
  for (const row of gapRows) {
    if (!perStoreGaps.has(row.store_id)) perStoreGaps.set(row.store_id, []);
    perStoreGaps.get(row.store_id).push(row.gap_pct);
  }
  const storesWithGaps = [...perStoreGaps.entries()]
    .map(([storeId, values]) => ({
      store: storeById[storeId]?.domain || "",
      median_gap_pct: Math.round((median(values) ?? 0) * 10) / 10,
      samples: values.length,
      partial_scan: !healthById[storeId]?.has_complete_full_scan,
    }))
    .sort((left, right) => left.median_gap_pct - right.median_gap_pct);

  return {
    available: rows.length > 0,
    reason: rows.length ? null : "No verified competitor matches yet.",
    // CHECKPOINT 13 D15.1: this read `latest_finished_at || last_complete_at`,
    // and neither field exists on buildStoreHealth's rows, so the real answer was
    // always null and the Dashboard printed "as of --". The newest scan any store
    // actually finished is what the section is as-of.
    as_of: sriLankaAsOf(
      [...storeHealth]
        .map((row) => row.last_successful_full_at || row.last_scan?.finished_at || null)
        .filter(Boolean)
        .sort()
        .pop() || null,
    ),
    biggest_gaps: gaps,
    latest_changes: changes,
    brands: brands.slice(0, 12),
    store_gaps: storesWithGaps.filter((row) => row.samples >= 5),
    store_gaps_hidden: storesWithGaps.filter((row) => row.samples < 5).length,
    counts: {
      accepted_matches: rows.length,
      stores: new Set(rows.map((row) => row.store_id)).size,
      // How many in-stock verified pairs were left out of the gap figures because
      // they look like a bundle or a pack. The report states this number.
      gap_excluded_pairs: excludedGapPairs,
      gap_eligible_pairs: gapRows.filter((row) => row.in_stock).length,
    },
  };
}
