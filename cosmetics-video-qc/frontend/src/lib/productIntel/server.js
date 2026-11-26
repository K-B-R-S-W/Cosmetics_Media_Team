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

export function trustModeFrom(params) {
  return normaliseTrustMode(params.get("trust") || "strict");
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
 * Review reads only pending matches plus a title label per variant and offer.
 * The route pages first and builds rows for the page only; evidence is hydrated
 * for those 50 ids.
 */
export async function loadReviewData(supabase) {
  const [stores, ownProducts, ownVariants, matches] = await Promise.all([
    loadStores(supabase),
    loadOwnProducts(supabase),
    loadOwnVariants(supabase),
    loadMatches(supabase),
  ]);
  const pending = matches.filter((match) => String(match.state || "") === "pending");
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
  return { stores, ownProducts, ownVariants, matches, offers, pending, labels };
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
