// CHECKPOINT 6 STEP B - measure each Product Intel API route end to end.
//
// Imports the real server modules and reports, per route: total time, rows
// loaded per table, payload bytes and the KPI totals (so before/after can be
// diffed exactly). It does not change any Product Intel code.
//
// Usage: node scripts/measure_product_intel_api.mjs [--json <path>]

import { writeFileSync } from "node:fs";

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
  loadEvents,
  loadScans,
  loadStoreScans,
  loadStores,
  priceResponse,
} from "../src/lib/productIntel/data.js";
import {
  loadBrandData,
  loadChangesData,
  loadOverviewData,
  loadPriceData,
  loadReviewData,
  trustModeFrom,
} from "../src/lib/productIntel/server.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const ROUTES = {
  overview: async (params) => {
    const data = await loadOverviewData(supabase);
    const events = data.events;
    return {
      loaded: {
        stores: data.stores.length,
        store_scans: data.storeScans.length,
        own_products: data.ownProducts.length,
        own_variants: data.ownVariants.length,
        matches: data.matches.length,
        offers: data.offers.length,
        events: events.length,
      },
      payload: buildOverview({
        ownProducts: data.ownProducts,
        ownVariants: data.ownVariants,
        matches: data.matches,
        offers: data.offers,
        stores: data.stores,
        storeHealth: data.storeHealth,
        events,
        exclusionReasons: data.exclusionReasons,
        trustMode: trustModeFrom(params),
      }),
    };
  },
  prices: async (params) => {
    const data = await loadPriceData(supabase);
    const rows = buildPriceRows({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      matches: data.matches,
      offers: data.offers,
      stores: data.stores,
      storeHealth: data.storeHealth,
      trustMode: trustModeFrom(params),
      exclusionReasons: data.exclusionReasons,
    });
    return {
      loaded: {
        stores: data.stores.length,
        store_scans: data.storeScans.length,
        own_products: data.ownProducts.length,
        own_variants: data.ownVariants.length,
        matches: data.matches.length,
        offers: data.offers.length,
      },
      payload: {
        trust_mode: trustModeFrom(params),
        ...priceResponse(rows, params, {
          stores: data.stores.filter((store) => !store.is_own),
        }),
      },
    };
  },
  brands: async () => {
    const data = await loadBrandData(supabase);
    const competitor = data.stores.filter((store) => !store.is_own);
    const rows = buildBrandMatrix({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      offers: data.offers,
      stores: competitor,
      storeHealth: data.storeHealth,
      listings: data.listings,
    });
    return {
      loaded: {
        stores: data.stores.length,
        store_scans: data.storeScans.length,
        own_products: data.ownProducts.length,
        own_variants: data.ownVariants.length,
        offers: data.offers.length,
        listings: data.listings.length,
      },
      payload: buildBrandResponse(rows, new URLSearchParams(), { stores: competitor }),
    };
  },
  review: async () => {
    // Mirrors the route: filter the light list, build rows for the page only.
    const { filterReviewRows, paginate } = await import(
      "../src/lib/productIntel/filters.js"
    );
    const { hydrateEvidenceByIds } = await import(
      "../src/lib/productIntel/data.js"
    );
    const data = await loadReviewData(supabase);
    const light = data.pending.map((match) => ({
      id: match.id,
      reason: match.reason,
      created_at: match.created_at,
      our_title: data.labels[String(match.own_variant_id)] || "",
      offer_title: data.labels[String(match.offer_id)] || "",
    }));
    const pageMeta = paginate(
      filterReviewRows(light, { reason: "", q: "" }),
      1,
      50,
    );
    const pageIds = new Set(pageMeta.rows.map((row) => String(row.id)));
    const pageMatches = data.pending.filter((match) => pageIds.has(String(match.id)));
    const rows = buildReviewQueue({
      matches: pageMatches,
      ownVariants: data.ownVariants,
      ownProducts: data.ownProducts,
      offers: data.offers,
      stores: data.stores,
      includeEvidence: false,
    });
    const evidence = await hydrateEvidenceByIds(supabase, rows.map((row) => row.id));
    return {
      loaded: {
        matches: data.matches.length,
        pending: data.pending.length,
        own_products: data.ownProducts.length,
        own_variants: data.ownVariants.length,
        offers: data.offers.length,
      },
      payload: {
        ...pageMeta,
        rows: rows.map((row) => ({ ...row, evidence: evidence[String(row.id)] || {} })),
      },
    };
  },
  changes: async () => {
    const data = await loadChangesData(supabase);
    const rows = buildChanges({
      events: data.events,
      offers: data.offers,
      matches: data.matches,
      stores: data.stores,
      storeScans: data.storeScans,
    });
    return {
      loaded: {
        stores: data.stores.length,
        store_scans: data.storeScans.length,
        matches: data.matches.length,
        events: data.events.length,
        offers: data.offers.length,
      },
      payload: buildChangesResponse(rows, new URLSearchParams()),
    };
  },
  stores: async () => {
    const [stores, storeScans, scans] = await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadScans(supabase, 30),
    ]);
    const storeHealth = buildStoreHealth(stores, storeScans);
    return {
      loaded: {
        stores: stores.length,
        store_scans: storeScans.length,
        scans: scans.length,
      },
      payload: {
        ...buildStoresView({ stores, storeHealth, scans, storeScans }),
        apify_cap_usd: 0,
        wake_enabled: false,
      },
    };
  },
};

async function main() {
  const outPath = process.argv.includes("--json")
    ? process.argv[process.argv.indexOf("--json") + 1]
    : null;
  const results = {};
  for (const [name, run] of Object.entries(ROUTES)) {
    const params = new URLSearchParams();
    const started = performance.now();
    let loaded;
    let payload;
    try {
      ({ loaded, payload } = await run(params));
    } catch (error) {
      const totalMs = Math.round(performance.now() - started);
      results[name] = { total_ms: totalMs, failed: String(error?.message || error) };
      console.log(
        name.padEnd(9),
        `total ${String(totalMs).padStart(6)} ms`,
        `FAILED: ${String(error?.message || error).slice(0, 80)}`,
      );
      continue;
    }
    const totalMs = Math.round(performance.now() - started);
    const bytes = Buffer.byteLength(JSON.stringify(payload));
    const result = {
      total_ms: totalMs,
      loaded,
      rows_loaded: Object.values(loaded).reduce((sum, value) => sum + value, 0),
      payload_kb: Math.round((bytes / 1024) * 10) / 10,
      payload_rows: Array.isArray(payload?.rows)
        ? payload.rows.length
        : Array.isArray(payload?.stores)
          ? payload.stores.length
          : null,
      kpi_totals: payload?.kpis?.totals || null,
      matching_coverage: payload?.kpis?.matching_coverage || null,
      price_position: payload?.kpis?.price_position || null,
      competitor_price_index: payload?.kpis?.competitor_price_index ?? null,
    };
    results[name] = result;
    console.log(
      name.padEnd(9),
      `total ${String(result.total_ms).padStart(6)} ms`,
      `rows ${String(result.rows_loaded).padStart(6)}`,
      `payload ${String(result.payload_kb).padStart(7)} KB`,
    );
  }
  console.log(JSON.stringify(results, null, 2));
  if (outPath) writeFileSync(outPath, JSON.stringify(results, null, 2));
}

main().catch((error) => {
  console.log("FAILED", error?.message || JSON.stringify(error));
  process.exit(1);
});
