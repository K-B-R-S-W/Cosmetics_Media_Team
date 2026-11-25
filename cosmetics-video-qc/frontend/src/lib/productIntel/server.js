import {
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

export async function loadKpiData(supabase) {
  const [stores, storeScans, ownProducts, ownVariants, matches, rules] = await Promise.all([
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
  const storeHealth = buildStoreHealth(stores, storeScans);
  const productsById = Object.fromEntries(ownProducts.map((product) => [String(product.id), product]));
  const exclusionReasons = {};
  for (const variant of ownVariants) {
    const reason = exclusionReasonFor(
      variant,
      productsById[String(variant.own_product_id)] || {},
      rules,
    );
    if (reason) exclusionReasons[String(variant.id)] = reason;
  }
  return { stores, storeScans, ownProducts, ownVariants, matches, offers, storeHealth, exclusionReasons };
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
  return { stores, ownProducts, ownVariants, matches, offers, pending };
}

export async function loadChangesData(supabase) {
  const [stores, storeScans, matches, events, scans] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    loadMatches(supabase),
    loadEvents(supabase),
    loadScans(supabase, 30),
  ]);
  const offers = await loadOffersByIds(
    supabase,
    events.map((event) => event.offer_id).filter(Boolean),
  );
  return { stores, storeScans, matches, events, scans, offers };
}
