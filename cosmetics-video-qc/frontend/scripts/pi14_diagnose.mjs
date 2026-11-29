/**
 * CHECKPOINT 14 evidence, READ-ONLY.
 *
 *   node --env-file=.env.local scripts/pi14_diagnose.mjs
 *
 * Item 1b: the current top gaps with titles, sizes, barcodes, prices, ratio, and a
 *          bundle verdict from the SAME vocabulary the matcher uses.
 * Item 3a: every own brand key that is really a store name or domain.
 *
 * It performs no INSERT, UPDATE, UPSERT or DELETE.
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env");
  process.exit(2);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

const server = await import("../src/lib/productIntel/server.js");
const data = await import("../src/lib/productIntel/data.js");
const gapRules = await import("../src/lib/productIntel/gapRules.js");

// ---- load everything the Dashboard section loads -------------------------
const dashboardData = await (await import("../src/lib/productIntel/dashboard.js")).loadDashboardData(
  supabase,
);

const storeById = Object.fromEntries(dashboardData.stores.map((s) => [String(s.id), s]));
const offerById = Object.fromEntries(dashboardData.offers.map((o) => [String(o.id), o]));
const variantById = Object.fromEntries(dashboardData.ownVariants.map((v) => [String(v.id), v]));

const pairs = [];
for (const match of dashboardData.matches) {
  const variant = variantById[String(match.own_variant_id)];
  const offer = offerById[String(match.offer_id)];
  if (!variant || !offer) continue;
  const ourPrice = Number(variant.effective_price_lkr);
  const theirPrice = Number(offer.effective_price_lkr);
  if (!(ourPrice > 0) || !(theirPrice > 0)) continue;
  pairs.push({
    our_title: variant.title || "",
    their_title: offer.title || "",
    our_barcode: variant.barcode || variant.gtin || "",
    their_barcode: offer.barcode || offer.gtin || "",
    our_size: variant.size_text || "",
    their_size: offer.size_text || "",
    store: storeById[String(match.store_id)]?.domain || "",
    our_price: ourPrice,
    their_price: theirPrice,
    ratio: theirPrice / ourPrice,
    gap_pct: ((theirPrice - ourPrice) * 100) / ourPrice,
    in_stock: String(offer.stock_state) === "in_stock",
    match_state: match.state,
    confidence: match.confidence,
  });
}

// ---- item 1b: the current top gaps, before any exclusion -----------------
const inStock = pairs.filter((row) => row.in_stock);
const ranked = inStock.slice().sort((a, b) => Math.abs(b.gap_pct) - Math.abs(a.gap_pct));

function describe(row) {
  const verdict = gapRules.gapEligibility({
    ourTitle: row.our_title,
    theirTitle: row.their_title,
    ourPrice: row.our_price,
    theirPrice: row.their_price,
  });
  return {
    product: row.our_title,
    store: row.store,
    their_title: row.their_title,
    our_size: row.our_size,
    their_size: row.their_size,
    our_barcode: row.our_barcode,
    their_barcode: row.their_barcode,
    barcodes_equal: Boolean(row.our_barcode) && row.our_barcode === row.their_barcode,
    our_price: row.our_price,
    their_price: row.their_price,
    ratio: Math.round(row.ratio * 1000) / 1000,
    gap_pct: Math.round(row.gap_pct * 10) / 10,
    excluded: verdict.excluded,
    reason: verdict.reason,
    our_types: verdict.our_types,
    their_types: verdict.their_types,
    bundle_marker:
      gapRules.bundleMarker(row.their_title) || gapRules.bundleMarker(row.our_title),
  };
}

const top50 = ranked.slice(0, 50).map(describe);
const eligibleTop5 = ranked
  .map((row, index) => ({ row, index }))
  .filter(({ row }) => !gapRules.gapEligibility({
    ourTitle: row.our_title,
    theirTitle: row.their_title,
    ourPrice: row.our_price,
    theirPrice: row.their_price,
  }).excluded)
  .slice(0, 5);

const excludedFromTop50 = top50.filter((row) => row.excluded);
const allExcluded = pairs.filter((row) => {
  if (!row.in_stock) return false;
  return gapRules.gapEligibility({
    ourTitle: row.our_title,
    theirTitle: row.their_title,
    ourPrice: row.our_price,
    theirPrice: row.their_price,
  }).excluded;
});

// ---- item 3a: store-name brand keys -------------------------------------
const domains = dashboardData.stores.map((s) => String(s.domain || "").toLowerCase());
const text = await import("../src/lib/productIntel/text.js");
const storeKeys = text.storeNameKeys(dashboardData.stores);

const ownByBrand = new Map();
for (const variant of dashboardData.ownVariants) {
  const raw = String(variant.brand_key || "");
  const hit = text.storeVendorKey(raw, storeKeys);
  if (!hit) continue;
  const entry = ownByBrand.get(raw) || { raw, key: hit, products: 0, samples: [] };
  entry.products += 1;
  if (entry.samples.length < 3) {
    entry.samples.push({
      vendor: variant.brand_raw || variant.vendor || null,
      title: variant.title,
    });
  }
  ownByBrand.set(raw, entry);
}

const offending = [...ownByBrand.values()].sort((a, b) => b.products - a.products);

const report = {
  pairs_total: pairs.length,
  in_stock_pairs: inStock.length,
  excluded_in_stock_pairs: allExcluded.length,
  excluded_share_pct: Math.round((allExcluded.length * 10000) / inStock.length) / 100,
  current_top5: ranked.slice(0, 5).map(describe),
  eligible_top5: eligibleTop5.map(({ row }) => ({
    product: row.our_title,
    store: row.store,
    our_price: row.our_price,
    their_price: row.their_price,
    gap_pct: Math.round(row.gap_pct * 10) / 10,
  })),
  top50_excluded_count: excludedFromTop50.length,
  top50_excluded: excludedFromTop50,
  excluded_reasons: allExcluded.reduce((acc, row) => {
    const reason = gapRules.gapEligibility({
      ourTitle: row.our_title,
      theirTitle: row.their_title,
      ourPrice: row.our_price,
      theirPrice: row.their_price,
    }).reason;
    acc[reason] = (acc[reason] || 0) + 1;
    return acc;
  }, {}),
  // Ratio-integer exclusions, so the report can show they are separate.
  ratio_exclusions: allExcluded
    .filter((row) => {
      const verdict = gapRules.gapEligibility({
        ourTitle: row.our_title,
        theirTitle: row.their_title,
        ourPrice: row.our_price,
        theirPrice: row.their_price,
      });
      return verdict.reason === "pack_ratio";
    })
    .slice(0, 10)
    .map((row) => ({
      product: row.our_title,
      store: row.store,
      ratio: Math.round(row.ratio * 1000) / 1000,
      our_price: row.our_price,
      their_price: row.their_price,
    })),
  brand: {
    registered_store_domains: domains,
    store_name_keys_detected: [...storeKeys].sort(),
    offending_keys: offending,
    offending_product_count: offending.reduce((total, item) => total + item.products, 0),
  },
};

console.log(JSON.stringify(report, null, 2));
