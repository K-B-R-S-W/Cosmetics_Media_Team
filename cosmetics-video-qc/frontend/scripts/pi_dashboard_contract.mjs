/**
 * CHECKPOINT 13 D15.1d: the Dashboard section, computed on REAL data, READ-ONLY.
 *
 * It calls the same loader and builder the route calls and prints the four blocks.
 * It deliberately performs no INSERT, UPDATE, UPSERT or DELETE of any kind: an
 * earlier revision of this script probed the snapshot CHECK by upserting a
 * temporary row, and that is exactly the kind of write a contract script must not
 * do. The CHECK violation is now proven by a unit test with a fake client instead
 * (tests/productIntelDashboardRoute.test.mjs).
 *
 *   node --env-file=.env.local scripts/pi_dashboard_contract.mjs
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env");
  process.exit(2);
}

const data = await import("../src/lib/productIntel/data.js");
const { loadDashboardData } = await import("../src/lib/productIntel/dashboard.js");

const supabase = createClient(url, key, { auth: { persistSession: false } });

const started = Date.now();
const dashboardData = await loadDashboardData(supabase);
const loadMs = Date.now() - started;
const section = data.buildDashboardSection(dashboardData);

const report = {
  available: section.available,
  reason: section.reason,
  as_of: section.as_of,
  load_ms: loadMs,
  counts: section.counts,
  biggest_gaps: {
    count: section.biggest_gaps.length,
    top: section.biggest_gaps.map((row) => ({
      product: row.product,
      store: row.store,
      gap_pct: row.gap_pct,
      our_price: row.our_price,
      their_price: row.their_price,
    })),
    every_row_named: section.biggest_gaps.every((row) => Boolean(row.product)),
  },
  latest_changes: {
    count: section.latest_changes.length,
    top: section.latest_changes.map((row) => ({
      product: row.product,
      store: row.store,
      change: row.change,
      at: row.at,
    })),
    all_have_titles: section.latest_changes.every(
      (row) => Boolean(row.product) && row.product !== "Unknown product",
    ),
  },
  brand_ranking: {
    count: section.brands.length,
    top: section.brands.slice(0, 5).map((row) => ({
      brand: row.brand,
      our_rank: row.our_rank,
      of: row.stores_carrying,
      our_products: row.our_products,
      stores: (row.stores || []).length,
    })),
  },
  price_gap_by_store: {
    count: section.store_gaps.length,
    hidden_below_min_sample: section.store_gaps_hidden,
    rows: section.store_gaps.map((row) => ({
      store: row.store,
      median_gap_pct: row.median_gap_pct,
      sample_size: row.samples,
    })),
  },
  // The Dashboard's own contract: the section must never be an error placeholder
  // when the underlying data exists.
  blocks_are_populated:
    section.biggest_gaps.length > 0 &&
    section.latest_changes.length > 0 &&
    section.brands.length > 0,
};

console.log(JSON.stringify(report, null, 2));
process.exit(report.available ? 0 : 1);
