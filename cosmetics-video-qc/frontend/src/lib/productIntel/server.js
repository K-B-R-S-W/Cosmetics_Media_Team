import {
  COLS,
  buildStoreHealth,
  exclusionReasonFor,
  loadBrandListings,
  loadEvents,
  loadExclusionRules,
  loadMatches,
  loadOffers,
  loadOffersByIds,
  loadOwnProducts,
  loadOwnVariants,
  loadScans,
  loadStoreScans,
  loadStores,
} from "./data.js";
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
export async function loadPriorityBrands(supabase) {
  try {
    const { data, error } = await supabase
      .from("settings")
      .select("value")
      .eq("key", "product_intel_priority_brands")
      .limit(1);
    if (error || !data?.length) return DEFAULT_PRIORITY_BRANDS;
    let value = data[0].value;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return DEFAULT_PRIORITY_BRANDS;
      }
    }
    if (value && !Array.isArray(value) && Array.isArray(value.brands)) {
      value = value.brands;
    }
    if (!Array.isArray(value)) return DEFAULT_PRIORITY_BRANDS;
    const brands = value.map((item) => String(item).trim()).filter(Boolean);
    return brands.length ? brands : DEFAULT_PRIORITY_BRANDS;
  } catch {
    return DEFAULT_PRIORITY_BRANDS;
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
  return {
    stores,
    storeScans,
    ownProducts,
    ownVariants,
    matches,
    offers,
    storeHealth: buildStoreHealth(stores, storeScans),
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
  return {
    stores,
    storeScans,
    ownProducts,
    ownVariants,
    offers,
    listings,
    storeHealth: buildStoreHealth(stores, storeScans),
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
 */
export async function loadReviewData(supabase, { view = "pending" } = {}) {
  const [stores, ownProducts, ownVariants, matches] = await Promise.all([
    loadStores(supabase),
    loadOwnProducts(supabase),
    loadOwnVariants(supabase),
    loadMatches(supabase),
  ]);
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

  const { data: matchRows, error: matchError } = variantIds.length
    ? await supabase
        .from("product_intel_matches")
        .select(COLS.matches)
        .in("own_variant_id", Array.from(new Set(variantIds)))
    : { data: [], error: null };
  if (matchError) throw matchError;
  const matches = (matchRows || []).map((row) => ({
    ...row,
    evidence: row.edition ? { edition: row.edition } : {},
  }));
  const offers = await loadOffersByIds(
    supabase,
    matches.map((match) => match.offer_id).filter(Boolean),
  );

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
  const [stores, storeScans, events, scans] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    loadEvents(supabase),
    loadScans(supabase, 30),
  ]);
  const offers = await loadOffersByIds(
    supabase,
    events.map((event) => event.offer_id).filter(Boolean),
  );
  // Changes only needs which offers are matched, for the "matched only" filter.
  const matches = await loadMatches(supabase);
  return { stores, storeScans, matches, events, scans, offers };
}
