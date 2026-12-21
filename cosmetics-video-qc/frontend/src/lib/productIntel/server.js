import {
  COLS,
  buildStoreHealth,
  exclusionReasonFor,
  fetchAll,
  loadBrandListings,
  loadDecidedMatches,
  loadEvents,
  loadExclusionRules,
  loadMatches,
  loadOffers,
  loadOffersByIds,
  loadOwnProducts,
  loadOwnVariants,
  loadProductMatches,
  loadStoreScans,
  loadStores,
  restrictToAnalysisStores,
} from "./data.js";
import { BACK_IN_STOCK_DAYS } from "./offerStatus.js";
import { brandKeysFromProfile, otherCompany } from "./companyVocab.js";
import { normaliseTrustMode } from "./kpi.js";

/**
 * One matching mode. Any `?trust=` value, including an old `expanded` bookmark,
 * is accepted and ignored so no request can select a different mode or fail.
 */
export function trustModeFrom() {
  return normaliseTrustMode();
}

/** A Product Intel display default, editable without a deploy. */
export const DEFAULT_PRIORITY_BRANDS = [
  "anua",
  "arencia",
  "aveeno",
  "axisy",
  "cantu",
  "centella",
  "centellian24",
  "cerave",
  "cetaphil",
  "cosrx",
  "dralthea",
  "garnier",
  "glutawhite",
  "jovees",
  "keune",
  "ksecret",
  "larocheposay",
  "loreal",
  "medicube",
  "mielle",
  "neutrogena",
  "nivea",
  "ogx",
  "olay",
  "olifair",
  "palmers",
  "savol",
  "stives",
  "theordinary",
  "tresemme",
  "vaseline",
];

/**
 * The editable priority brand list.
 *
 * Stored under the Product Intel key in public.settings; the built-in list is
 * the fallback so a fresh environment still renders Brand Presence. A read
 * failure is not fatal: the default list is a valid answer.
 */
export async function loadPriorityBrands(supabase, other = otherCompany()) {
  const stored = await storedPriorityBrands(supabase);
  if (stored) return stored;
  if (!other) return DEFAULT_PRIORITY_BRANDS;
  // Another company never sees the built-in (beauty) list: its own brands, or none.
  try {
    const { data } = await supabase
      .from("settings")
      .select("value")
      .eq("key", "company_profile")
      .limit(1);
    return brandKeysFromProfile(data?.[0]?.value);
  } catch {
    return [];
  }
}

async function storedPriorityBrands(supabase) {
  try {
    const { data, error } = await supabase
      .from("settings")
      .select("value")
      .eq("key", "product_intel_priority_brands")
      .limit(1);
    if (error || !data?.length) return null;
    let value = data[0].value;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    }
    if (value && !Array.isArray(value) && Array.isArray(value.brands)) {
      value = value.brands;
    }
    if (!Array.isArray(value)) return null;
    const brands = value.map((item) => String(item).trim()).filter(Boolean);
    return brands.length ? brands : null;
  } catch {
    return null;
  }
}

function exclusionMap(ownProducts, ownVariants, rules) {
  const productsById = Object.fromEntries(
    ownProducts.map((product) => [String(product.id), product]),
  );
  const reasons = {};
  for (const variant of ownVariants) {
    const reason = exclusionReasonFor(
      variant,
      productsById[String(variant.own_product_id)] || {},
      rules,
    );
    if (reason) reasons[String(variant.id)] = reason;
  }
  return reasons;
}

/**
 * One parallel wave for every independent table, then offers by id. The old
 * chain of three sequential waves added a full round trip per wave.
 */
async function coreAndOffers(supabase) {
  const [stores, storeScans, ownProducts, ownVariants, matches, rules] =
    await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadOwnProducts(supabase),
      loadOwnVariants(supabase),
      loadMatches(supabase),
      loadExclusionRules(supabase),
    ]);
  const offers = await loadOffersByIds(
    supabase,
    matches.map((match) => match.offer_id).filter(Boolean),
  );
  const scoped = restrictToAnalysisStores({ stores, storeScans, matches, offers });
  return {
    ...scoped,
    ownProducts,
    ownVariants,
    storeHealth: buildStoreHealth(scoped.stores, scoped.storeScans),
    exclusionReasons: exclusionMap(ownProducts, ownVariants, rules),
  };
}

export async function loadOverviewData(supabase) {
  const [core, events] = await Promise.all([
    coreAndOffers(supabase),
    loadEvents(supabase, { limit: 60 }),
  ]);
  return { ...core, events };
}

/** Prices needs no events and no scan history. */
export async function loadPriceData(supabase) {
  return coreAndOffers(supabase);
}

/** Kept for the refunded callers; Prices now uses loadPriceData. */
export async function loadKpiData(supabase) {
  return loadOverviewData(supabase);
}

export async function loadBrandData(supabase) {
  const [stores, storeScans, ownProducts, ownVariants, offers, listings] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    loadOwnProducts(supabase),
    loadOwnVariants(supabase),
    loadOffers(supabase),
    loadBrandListings(supabase),
  ]);
  const scoped = restrictToAnalysisStores({ stores, storeScans, offers, listings });
  return {
    ...scoped,
    ownProducts,
    ownVariants,
    storeHealth: buildStoreHealth(scoped.stores, scoped.storeScans),
  };
}

/**
 * Review reads only the rows the caller needs plus a title label per variant
 * and offer. The route pages first and builds rows for the page only; evidence
 * is hydrated for those 50 ids.
 *
 * `view` selects the row set:
 *   pending - candidates awaiting a person (the default)
 *   decided - decisions an automatic rule made, so a reviewer can undo one
 *
 * The two views are read with DIFFERENT queries on purpose:
 *   * pending uses the list columns and accepted+pending states, which is what
 *     the pending queue can contain;
 *   * decided must include rejected rows, because a rule's `rejected` decision
 *     is exactly what the "Decided by rules" view exists to show and undo. That
 *     is why it uses `loadDecidedMatches`, filtered by `system_rule` in the
 *     database rather than by scanning the whole table here.
 */
export async function loadReviewData(supabase, { view = "pending" } = {}) {
  const [allStores, ownProducts, ownVariants, allMatches] = await Promise.all([
    loadStores(supabase),
    loadOwnProducts(supabase),
    loadOwnVariants(supabase),
    view === "decided" ? loadDecidedMatches(supabase) : loadMatches(supabase),
  ]);
  // Stores switched off or non-direct are not reviewed: their matches never count.
  const { stores, matches } = restrictToAnalysisStores({ stores: allStores, matches: allMatches });
  // A pair whose rule decision a person undid must never resurface as decided,
  // and must never be decided again by the rules. The stamp lives on the audit
  // rows, so it is read here rather than trusted from the match row.
  const { data: undoneRows, error: undoneError } = await supabase
    .from("product_intel_review_decisions")
    .select("match_id")
    .not("undone_at", "is", null)
    .limit(10000);
  if (undoneError) throw undoneError;
  const undone = new Set((undoneRows || []).map((row) => String(row.match_id)));
  const annotated = matches.map((match) =>
    undone.has(String(match.id)) ? { ...match, system_undone_at: true } : match,
  );
  const pending =
    view === "decided"
      ? annotated.filter(
          (match) => String(match.system_rule || "") && !match.system_undone_at,
        )
      : annotated.filter((match) => String(match.state || "") === "pending");
  const offers = await loadOffersByIds(
    supabase,
    pending.map((match) => match.offer_id).filter(Boolean),
  );
  const productTitles = Object.fromEntries(
    ownProducts.map((product) => [String(product.id), product.title || ""]),
  );
  const labels = {};
  for (const variant of ownVariants) {
    labels[String(variant.id)] =
      productTitles[String(variant.own_product_id)] || variant.title || "";
  }
  for (const offer of offers) labels[String(offer.id)] = offer.title || "";
  return { stores, ownProducts, ownVariants, matches: annotated, offers, pending, labels };
}

/** One product plus the offers for its variants, on row expansion. */
export async function loadProductOfferData(supabase, productId) {
  const [stores, storeScans, rules] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    loadExclusionRules(supabase),
  ]);
  const { data: productRows, error } = await supabase
    .from("product_intel_own_products")
    .select(COLS.ownProducts)
    .eq("id", productId)
    .limit(1);
  if (error) throw error;
  const product = (productRows || [])[0] || null;
  if (!product) return { product: null };

  const { data: variantRows, error: variantError } = await supabase
    .from("product_intel_own_variants")
    .select(COLS.ownVariants)
    .eq("own_product_id", productId);
  if (variantError) throw variantError;
  const variants = variantRows || [];
  const variantIds = variants.map((variant) => String(variant.id));

  // EVERY state for this one product, rejected included: the expansion reports
  // how many candidates were checked and not verified, so dropping rejected
  // rows here would change a number the page prints. The filter is
  // `own_variant_id`, so this stays a per-product read and never a bulk one.
  const matches = await loadProductMatches(
    supabase,
    variantIds.length ? variantIds : [],
  );
  const offers = await loadOffersByIds(
    supabase,
    matches.map((match) => match.offer_id).filter(Boolean),
  );
  // For the "back in stock" badge on these listings only.
  let events = [];
  if (offers.length) {
    const since = new Date(Date.now() - BACK_IN_STOCK_DAYS * 24 * 60 * 60 * 1000).toISOString();
    // Read by date, not by offer id: one product can have hundreds of listings,
    // too many ids for one request URL.
    events = await fetchAll(supabase, "product_intel_events", {
      select: "offer_id,event_type,observed_at",
      filters: [["eq", "event_type", "back_in_stock"], ["gte", "observed_at", since]],
      order: { column: "observed_at", ascending: false },
    });
  }

  const exclusionReasons = {};
  for (const variant of variants) {
    const reason = exclusionReasonFor(variant, product, rules);
    if (reason) exclusionReasons[String(variant.id)] = reason;
  }
  return {
    product,
    variants,
    matches,
    offers,
    events,
    stores,
    storeHealth: buildStoreHealth(stores, storeScans),
    exclusionReasons,
  };
}

/**
 * Verified tracked URLs per store: the distinct offers in each store that have a
 * verified match (barcode-verified or confirmed by a rule or a reviewer).
 *
 * Counted in the database rather than in JS because the list pages truncate the
 * match evidence, and because this is the exact predicate tracked mode uses.
 */
export async function trackedUrlCounts(supabase, storeIds) {
  const ids = (storeIds || []).map(String).filter(Boolean);
  if (!ids.length) return {};
  const counts = Object.fromEntries(ids.map((id) => [id, 0]));
  const pageSize = 1000;
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("product_intel_matches")
      .select("store_id,offer_id")
      .in("store_id", ids)
      .eq("state", "accepted")
      .in("confidence", ["barcode_verified", "confirmed"])
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const rows = data || [];
    const byStore = {};
    for (const row of rows) {
      const storeId = String(row.store_id || "");
      if (!storeId) continue;
      (byStore[storeId] ||= new Set()).add(String(row.offer_id || ""));
    }
    for (const [storeId, offers] of Object.entries(byStore)) {
      counts[storeId] = (counts[storeId] || 0) + offers.size;
    }
    if (rows.length < pageSize) break;
    from += pageSize;
    if (from > 200000) break;
  }
  return counts;
}

export async function loadChangesData(supabase) {
  const [stores, storeScans, events] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    // `loadEvents` already defaults to the whole table. Price Changes pages 50
    // at a time and can widen to "All", so the row count must stay unclamped or
    // a row the UI offers would vanish; the saving here is that the list reads
    // `COLS.events` and no longer re-reads the 30 parent scans it never rendered.
    loadEvents(supabase, { statusLimit: 10000 }),
  ]);
  // The verified set drives the "matched only" filter and each row's priority.
  // `loadMatches` returns it without the rejected rows this view never inspects.
  const [matches, ownVariants] = await Promise.all([loadMatches(supabase), loadOwnVariants(supabase)]);
  // Priority looks at every confirmed listing of a product, not only changed ones.
  const offers = await loadOffersByIds(supabase, [
    ...events.map((event) => event.offer_id),
    ...matches.filter((match) => String(match.state) === "accepted").map((match) => match.offer_id),
  ]);
  return { ...restrictToAnalysisStores({ stores, storeScans, matches, events, offers }), ownVariants };
}

/**
 * Change events observed since `sinceIso`, newest first, for stores that count in
 * the analysis. The date filter runs in the database, so the export never reads the
 * whole events table. Used by the Excel export only.
 */
export async function loadEventsSince(supabase, sinceIso, stores) {
  const events = await fetchAll(supabase, "product_intel_events", {
    select: COLS.events,
    filters: [["gte", "observed_at", sinceIso]],
    order: { column: "observed_at", ascending: false },
    maxRows: 60000,
  });
  return restrictToAnalysisStores({ stores, events }).events;
}

/** One match and the rows it points at, for reviewing it on its own. */
export async function loadReviewMatch(supabase, matchId) {
  const empty = { matches: [], ownVariants: [], ownProducts: [], offers: [], stores: [] };
  if (!/^[0-9a-f-]{36}$/i.test(String(matchId))) return empty;
  const byId = async (table, columns, id) => {
    const { data, error } = await supabase.from(table).select(columns).eq("id", id).limit(1);
    if (error) throw error;
    return data || [];
  };
  const matches = await byId("product_intel_matches", COLS.matchesDetail, matchId);
  if (!matches.length) return empty;
  const [ownVariants, offers, stores] = await Promise.all([
    byId("product_intel_own_variants", COLS.ownVariants, matches[0].own_variant_id),
    byId("product_intel_offers", COLS.offers, matches[0].offer_id),
    loadStores(supabase),
  ]);
  const ownProducts = ownVariants.length
    ? await byId("product_intel_own_products", COLS.ownProducts, ownVariants[0].own_product_id)
    : [];
  return { matches, ownVariants, ownProducts, offers, stores };
}
