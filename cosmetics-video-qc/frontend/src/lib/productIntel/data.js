import { computeKpis, availableOffersForRecord, acceptsMatch, recordStatus } from "./kpi.js";
import { filterBrandRows, filterChangeRows, filterPriceRows, filterReviewRows, paginate, sortPriceRows } from "./filters.js";
import { familyKey, normaliseText, primarySize, unitPriceLkr } from "./text.js";

const PAGE = 1000;
const MAX_ROWS = 60000;

export async function fetchAll(
  supabase,
  table,
  { select = "*", filters = [], order = null, maxRows = MAX_ROWS, pageSize = PAGE } = {},
) {
  const rows = [];
  let from = 0;
  while (rows.length < maxRows) {
    let query = supabase.from(table).select(select);
    for (const [method, ...args] of filters) {
      query = query[method](...args);
    }
    if (order?.column) {
      query = query.order(order.column, { ascending: order.ascending !== false });
    }
    const to = from + pageSize - 1;
    const { data, error } = await query.range(from, to);
    if (error) throw error;
    if (!data?.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

export async function loadStores(supabase) {
  return fetchAll(supabase, "product_intel_stores", { order: { column: "domain" } });
}

export async function loadStoreScans(supabase) {
  return fetchAll(supabase, "product_intel_store_scans", {
    order: { column: "finished_at", ascending: false },
    maxRows: 4000,
  });
}

export async function loadOwnProducts(supabase) {
  return fetchAll(supabase, "product_intel_own_products", { order: { column: "title" } });
}

export async function loadOwnVariants(supabase) {
  return fetchAll(supabase, "product_intel_own_variants");
}

export async function loadMatches(supabase) {
  return fetchAll(supabase, "product_intel_matches");
}

export async function loadOffers(supabase) {
  return fetchAll(supabase, "product_intel_offers");
}

export async function loadOffersByIds(supabase, ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))];
  const rows = [];
  for (let index = 0; index < unique.length; index += 200) {
    const chunk = unique.slice(index, index + 200);
    const { data, error } = await supabase.from("product_intel_offers").select("*").in("id", chunk);
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}

export async function loadEvents(supabase, { order = "observed_at", limit = 5000 } = {}) {
  return fetchAll(supabase, "product_intel_events", {
    order: { column: order, ascending: false },
    maxRows: limit,
  });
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
  return fetchAll(supabase, "product_intel_brand_aliases");
}

export async function loadExclusionRules(supabase) {
  return fetchAll(supabase, "product_intel_exclusion_rules", {
    filters: [["eq", "is_active", true]],
  });
}

export function buildStoreHealth(stores, storeScans) {
  const byStore = new Map();
  for (const store of stores) {
    byStore.set(String(store.id), {
      store_id: String(store.id),
      domain: store.domain,
      has_complete_full_scan: false,
      last_successful_full_at: null,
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

function brandLabelFor(brand, offers, products) {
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
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  return brand
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function highestConfidence(matches, trustMode) {
  const accepted = (matches || []).filter((match) => acceptsMatch(match, trustMode));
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
    image_url: null,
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
    available: Boolean(available),
    stale: Boolean(available?.stale),
    removed_at: offer.removed_at,
  };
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
    confidence: highestConfidence(matches, options.trustMode),
    offers: matches
      .map((match) => {
        const offer = offers[String(match.offer_id)];
        return offer ? offerView(offer, match, variant, options) : null;
      })
      .filter(Boolean),
  };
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
      offers_available: availableOffers.length,
      offers_total: allOffers.length,
      cheapest: cheapest
        ? {
            store_id: cheapest.store_id,
            store_domain: cheapest.store_domain,
            price_lkr: Number(cheapest.effective_price_lkr),
            offer_id: cheapest.id,
          }
        : null,
      difference_lkr: difference,
      gap_pct: gapPct,
      gap_lkr: difference,
      unit_price: {
        ours: primary.unit_price_lkr ?? null,
        competitor: cheapest?.unit_price_lkr ?? null,
      },
      confidence: highestConfidence(
        variants.flatMap((variant) => byVariant[String(variant.id)] || []),
        trustMode,
      ),
      positions: [...positions],
      store_ids: storeIds,
      stock_states: [...stockStates],
      editions: [...editions],
      max_cheaper_gap_pct: cheaperGaps.length ? Math.max(...cheaperGaps) : null,
      search: normaliseText(`${brand} ${product.title} ${primary.sku || ""} ${product.vendor || ""}`),
      variants: variantViews,
    });
  }
  return rows;
}

export function priceResponse(rows, params, { stores = [] } = {}) {
  const filters = {
    brand: params.get?.("brand") || "",
    store: params.get?.("store") || "",
    status: params.get?.("status") || "",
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
    rows: page.rows,
    filter_options: {
      brands: [...new Set(rows.map((row) => row.brand_key))].filter(Boolean).sort(),
      stores: stores.map((store) => ({ id: store.id, domain: store.domain })),
      families: [...new Set(rows.map((row) => row.family_key))].filter(Boolean).sort(),
    },
  };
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
  });
  const priceRows = buildPriceRows({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth,
    trustMode,
    exclusionReasons,
  });
  const storeDomains = Object.fromEntries(stores.map((store) => [String(store.id), store.domain]));
  const gaps = priceRows
    .filter((row) => Number.isFinite(Number(row.gap_pct)) && Number(row.gap_pct) < 0)
    .sort((left, right) => Number(left.gap_pct) - Number(right.gap_pct))
    .slice(0, 10);
  const offerById = offersById(offers);
  const changes = [...(events || [])]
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
  const listingSet = new Set(listings.map((row) => `${row.store_id}:${row.brand_key}`));
  const rows = [];
  for (const brand of [...brandKeys].sort()) {
    const brandOffers = offersByBrand.get(brand) || [];
    const carried = ownBrands.has(brand);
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
    rows.push({
      brand_key: brand,
      label: brandLabelFor(brand, brandOffers, ownProducts),
      carried,
      cells,
      total_products: brandOffers.length,
      total_available: brandOffers.filter(
        (offer) => offer.stock_state === "in_stock" && Number(offer.effective_price_lkr) > 0,
      ).length,
    });
  }
  return rows;
}

export function brandDetail({ brandKeyFilter, offers = [], stores = [] }) {
  const storesById = storeMap(stores);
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
  return [...byStore.entries()].map(([storeId, products]) => ({
    store_id: storeId,
    store_domain: storesById[storeId]?.domain || "",
    products: products.sort((left, right) => String(left.title).localeCompare(String(right.title))),
  }));
}

export function buildChanges({
  events = [],
  offers = [],
  matches = [],
  stores = [],
  storeScans = [],
  offerId = null,
}) {
  const offerById = offersById(offers);
  const storesById = storeMap(stores);
  const matchedOffers = new Set(matches.filter((match) => acceptsMatch(match, "expanded")).map((match) => String(match.offer_id)));
  const snapshotByStore = {};
  for (const scan of storeScans) {
    if (String(scan.status) === "complete" && String(scan.scope) === "full_catalogue") {
      snapshotByStore[String(scan.store_id)] = (snapshotByStore[String(scan.store_id)] || 0) + 1;
    }
  }
  const selected = offerId ? events.filter((event) => String(event.offer_id) === String(offerId)) : events;
  return selected.map((event) => {
    const offer = offerById[String(event.offer_id)] || {};
    return {
      ...event,
      event_type: event.event_type,
      store_domain: storesById[String(event.store_id)]?.domain || "",
      brand_key: offer.brand_key || "",
      title: offer.title || "",
      source_url: offer.source_url || "",
      matched: matchedOffers.has(String(event.offer_id)),
      stock_state: offer.stock_state || "",
      snapshot_count: snapshotByStore[String(event.store_id)] || 0,
      search: normaliseText(`${offer.title || ""} ${storesById[String(event.store_id)]?.domain || ""}`),
    };
  });
}

export function buildReviewQueue({
  matches = [],
  ownVariants = [],
  ownProducts = [],
  offers = [],
  stores = [],
}) {
  const variantsById = Object.fromEntries(ownVariants.map((variant) => [String(variant.id), variant]));
  const productsById = Object.fromEntries(ownProducts.map((product) => [String(product.id), product]));
  const offersMap = offersById(offers);
  const storesById = storeMap(stores);
  const rows = [];
  for (const match of matches) {
    if (String(match.state || "") !== "pending") continue;
    const variant = variantsById[String(match.own_variant_id)] || {};
    const product = productsById[String(variant.own_product_id)] || {};
    const offer = offersMap[String(match.offer_id)] || {};
    rows.push({
      id: match.id,
      reason: match.reason,
      confidence: match.confidence,
      state: match.state,
      created_at: match.created_at,
      evidence: match.evidence || {},
      barcode_conflict: String(match.confidence) === "barcode_conflict",
      own_variant_id: match.own_variant_id,
      our_title: product.title || variant.title || "",
      our_sku: variant.sku || "",
      our_price: variant.effective_price_lkr,
      our_regular: variant.compare_at_lkr,
      our_sale: variant.sale_price_text ? variant.price_lkr : null,
      our_currency: variant.currency,
      offer_id: match.offer_id,
      offer_title: offer.title || "",
      offer_url: offer.source_url || "",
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

export function buildStoresView({ stores = [], storeHealth = [], scans = [], storeScans = [] }) {
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  const storeRows = stores.map((store) => {
    const health = healthById[String(store.id)] || {};
    const latest = health.last_scan || null;
    return {
      id: store.id,
      domain: store.domain,
      display_name: store.display_name,
      is_own: store.is_own,
      platform: store.platform,
      extraction_route: store.extraction_route,
      brand_source: store.brand_source,
      barcode_source: store.barcode_source,
      stock_source: store.stock_source,
      apify_fallback_enabled: Boolean(store.apify_fallback_enabled),
      health,
      latest,
      last_successful_full_at: health.last_successful_full_at || null,
      last_tracked_at: health.last_tracked_at || null,
      products: latest?.records_read ?? null,
      coverage: latest?.expected_records
        ? {
            read: latest.records_read,
            expected: latest.expected_records,
            pct: Math.round((Number(latest.records_read || 0) * 100) / Number(latest.expected_records)),
          }
        : null,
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

export function buildChangesResponse(rows, params) {
  const filters = {
    event: params.get?.("event") || "",
    store: params.get?.("store") || "",
    brand: params.get?.("brand") || "",
    from: params.get?.("from") || "",
    to: params.get?.("to") || "",
    matchedOnly: params.get?.("matchedOnly") === "1",
    q: params.get?.("q") || "",
  };
  const filtered = filterChangeRows(rows, filters);
  const page = paginate(filtered, params.get?.("page") || 1, params.get?.pageSize || 50);
  return {
    ...page,
    rows: page.rows,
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

export function buildBrandResponse(rows, params, { stores = [] } = {}) {
  const filters = {
    q: params.get?.("q") || "",
    carried: params.get?.("carried") || "all",
    store: params.get?.("store") || "",
    state: params.get?.("state") || "",
  };
  const filtered = filterBrandRows(rows, filters);
  const page = paginate(filtered, params.get?.("page") || 1, params.get?.pageSize || 50);
  return {
    ...page,
    rows: page.rows,
    filter_options: {
      stores: stores.map((store) => ({ id: store.id, domain: store.domain })),
      states: [...new Set(rows.flatMap((row) => Object.values(row.cells || {}).map((cell) => cell.state)))].sort(),
    },
  };
}
