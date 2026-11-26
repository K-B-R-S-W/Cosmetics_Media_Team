import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

import {
  buildBrandMatrix,
  buildBrandResponse,
  buildChanges,
  buildChangesResponse,
  buildOverview,
  buildPriceRows,
  buildReviewQueue,
  buildReviewResponse,
  buildStoreHealth,
  buildStoresView,
  loadBrandListings,
  loadEvents,
  loadExclusionRules,
  loadMatches,
  loadOffers,
  loadOwnProducts,
  loadOwnVariants,
  loadScans,
  loadStoreScans,
  loadStores,
} from "../../src/lib/productIntel/data.js";

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  throw new Error("missing supabase server env");
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

const productsById = (rows) => Object.fromEntries(rows.map((row) => [String(row.id), row]));

async function main() {
  const [stores, storeScans, ownProducts, ownVariants, matches, rules, events, listings, scans] =
    await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadOwnProducts(supabase),
      loadOwnVariants(supabase),
      loadMatches(supabase),
      loadExclusionRules(supabase),
      loadEvents(supabase, { limit: 4000 }),
      loadBrandListings(supabase),
      loadScans(supabase, 30),
    ]);
  const offers = await loadOffers(supabase);
  const storeHealth = buildStoreHealth(stores, storeScans);
  const products = productsById(ownProducts);
  const exclusionReasons = {};
  for (const variant of ownVariants) {
    const product = products[String(variant.own_product_id)] || {};
    const title = String(product.title || variant.title || "");
    const sku = String(variant.sku || "");
    const price = Number(variant.effective_price_lkr);
    const currency = String(variant.currency || "LKR").toUpperCase();
    for (const rule of rules) {
      const type = String(rule.rule_type || "");
      const pattern = String(rule.pattern || "");
      const reason = String(rule.reason || type);
      if (type === "sku_prefix" && pattern && sku.toUpperCase().startsWith(pattern.toUpperCase())) {
        exclusionReasons[String(variant.id)] = reason;
        break;
      }
      if ((type === "title_regex" || type === "non_product") && pattern) {
        try {
          if (new RegExp(pattern, "i").test(title)) {
            exclusionReasons[String(variant.id)] = reason;
            break;
          }
        } catch {
          continue;
        }
      }
      if (type === "zero_price" && (!Number.isFinite(price) || price <= 0)) {
        exclusionReasons[String(variant.id)] = reason;
        break;
      }
      if (type === "non_lkr" && currency && currency !== "LKR") {
        exclusionReasons[String(variant.id)] = reason;
        break;
      }
    }
  }

  const overview = buildOverview({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth,
    events,
    exclusionReasons,
    trustMode: "strict",
  });
  const overviewExpanded = buildOverview({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth,
    events,
    exclusionReasons,
    trustMode: "expanded",
  });
  const priceRowsExpanded = buildPriceRows({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth,
    trustMode: "expanded",
    exclusionReasons,
  });
  const priceRows = buildPriceRows({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth,
    trustMode: "strict",
    exclusionReasons,
  });
  const competitorStores = stores.filter((store) => !store.is_own);
  const brandRows = buildBrandMatrix({
    ownProducts,
    ownVariants,
    offers,
    stores: competitorStores,
    storeHealth,
    listings,
  });
  const changeRows = buildChanges({ events, offers, matches, stores, storeScans });
  const reviewRows = buildReviewQueue({
    matches,
    ownVariants,
    ownProducts,
    offers,
    stores,
  });

  const payloads = {
    overview,
    overviewExpanded,
    pricesExpanded: {
      trust_mode: "expanded",
      matching_coverage: overviewExpanded.kpis?.matching_coverage || { count: 0, denominator: 0, pct: null },
      rows: priceRowsExpanded,
      total: priceRowsExpanded.length,
      page: 1,
      pageSize: 50,
      pages: 1,
      filter_options: { brands: [], stores: [], families: [] },
    },
    prices: {
      trust_mode: "strict",
      matching_coverage: overview.kpis?.matching_coverage || { count: 0, denominator: 0, pct: null },
      rows: priceRows,
      total: priceRows.length,
      page: 1,
      pageSize: 50,
      pages: 1,
      filter_options: {
        brands: [...new Set(priceRows.map((row) => row.brand_key))].filter(Boolean).sort(),
        stores: competitorStores.map((store) => ({ id: store.id, domain: store.domain })),
        families: [...new Set(priceRows.map((row) => row.family_key))].filter(Boolean).sort(),
      },
    },
    brands: buildBrandResponse(brandRows, new URLSearchParams(), { stores: competitorStores }),
    changes: buildChangesResponse(changeRows, new URLSearchParams()),
    review: buildReviewResponse(reviewRows, new URLSearchParams()),
    storesView: buildStoresView({ stores, storeHealth, scans, storeScans }),
    brandDetail: {
      brand_key: brandRows[0]?.brand_key || "",
      stores: [],
    },
    counts: {
      stores: stores.length,
      ownProducts: ownProducts.length,
      ownVariants: ownVariants.length,
      offers: offers.length,
      matches: matches.length,
      events: events.length,
      priceRows: priceRows.length,
      brandRows: brandRows.length,
      changeRows: changeRows.length,
      reviewRows: reviewRows.length,
      overviewTotals: overview.kpis?.totals || {},
    },
  };
  const out = process.argv[2];
  fs.writeFileSync(out, JSON.stringify(payloads), "utf8");
  console.log("WROTE", out);
  console.log("COUNTS", JSON.stringify(payloads.counts, null, 2));
}

main();
