/**
 * CHECKPOINT 15 A1 — why did the "Cosmetics.lk" rows survive?
 *
 * READ-ONLY. It compares what the SNAPSHOT serves against what the live builder
 * now produces, so the cause is proven rather than guessed.
 *
 *   node --env-file=.env.local scripts/pi15_brand_diag.mjs
 */
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const data = await import("../src/lib/productIntel/data.js");
const server = await import("../src/lib/productIntel/server.js");
const snapshots = await import("../src/lib/productIntel/snapshots.js");
const text = await import("../src/lib/productIntel/text.js");

const brandData = await server.loadBrandData(supabase);
const stores = [
  ...brandData.stores.filter((s) => s.is_own),
  ...brandData.stores.filter((s) => !s.is_own).sort((a, b) => String(a.domain).localeCompare(String(b.domain))),
];
const keys = text.storeNameKeys(stores);

// ---- what the SNAPSHOT holds right now (this is what the page renders) ----
const snap = await snapshots.getSnapshot(supabase, "brand_presence", "strict");
const snapRows = snap?.payload?.rows || [];

function storeNamed(rows) {
  return rows
    .map((row) => ({
      brand_key: row.brand_key,
      label: row.label,
      carried: row.carried,
      total_products: row.total_products,
      stores_carrying: row.stores_carrying,
      keyIsStore: text.storeVendorKey(String(row.brand_key || ""), keys),
      labelIsStore: text.isStoreName(String(row.label || ""), keys),
    }))
    .filter((row) => row.keyIsStore || row.labelIsStore);
}

// ---- what the LIVE builder produces now ----
const liveRows = data.buildBrandMatrix({
  ownProducts: brandData.ownProducts,
  ownVariants: brandData.ownVariants,
  offers: brandData.offers,
  stores,
  storeHealth: brandData.storeHealth,
  listings: brandData.listings,
});

// ---- does the cached payload still match the current schema/version? ----
const dataVersion = await snapshots.computeDataVersion(supabase);

const report = {
  data_version_now: dataVersion,
  snapshot: snap
    ? {
        data_version: snap.data_version,
        computed_at: snap.computed_at,
        version_matches: snap.data_version === dataVersion,
        schema_current: snapshots.isCurrentSchema(snap.payload),
        row_count: snapRows.length,
        store_named_rows: storeNamed(snapRows),
        /** The FIRST rows, i.e. what the table actually shows first. */
        first_rows: snapRows.slice(0, 8).map((row) => ({
          brand_key: row.brand_key,
          label: row.label,
          carried: row.carried,
          total_products: row.total_products,
          stores_carrying: row.stores_carrying,
        })),
      }
    : null,
  live: {
    row_count: liveRows.length,
    store_named_rows: storeNamed(liveRows),
    exclusions: liveRows.store_brand_exclusions,
  },
  /** How many live rows would route to the "no competitor presence" group. */
  live_zero_store_rows: liveRows.filter((row) => (row.stores_carrying || 0) === 0).length,
  live_with_store_rows: liveRows.filter((row) => (row.stores_carrying || 0) > 0).length,
};

console.log(JSON.stringify(report, null, 2));
