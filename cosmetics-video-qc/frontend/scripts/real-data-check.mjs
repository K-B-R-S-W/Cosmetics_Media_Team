/**
 * CHECKPOINT 11C 1.9: real-data verification of exactly what the BROWSER gets.
 *
 * A browser pass needs a real user session, which this environment does not have
 * (the Playwright harness starts a fake Supabase on 54321, and the real dev server
 * correctly answers 401 to an unauthenticated request). This runs the same server
 * functions the API routes call and then the SAME serialisation the routes use,
 * so the numbers below are the numbers the tabs render.
 *
 *   node --env-file=.env.local scripts/real-data-check.mjs
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env");
  process.exit(2);
}

const server = await import("../src/lib/productIntel/server.js");
const data = await import("../src/lib/productIntel/data.js");
const priceRows = await import("../src/lib/productIntel/priceRows.js");

const supabase = createClient(url, key, { auth: { persistSession: false } });
const report = {};

// Prices: build, then round-trip through the compact snapshot the client reads.
const priceData = await server.loadPriceData(supabase, {});
const rows = data.buildPriceRows(priceData);
const payload = priceRows.toCompactPayload({ rows, stores: priceData.stores });
const decoded = priceRows.fromCompactPayload(payload).rows;
report.prices = {
  built_rows: rows.length,
  served_rows: decoded.length,
  served_with_store_count: decoded.filter((row) => (row.store_count || 0) > 0).length,
  served_with_size: decoded.filter((row) => row.size).length,
  served_with_offers: decoded.filter((row) => (row.offers_total || 0) > 0).length,
  variant_images_built: rows.reduce(
    (total, row) => total + (row.variants || []).filter((v) => v.image_url).length,
    0,
  ),
};

// Brands
const brandData = await server.loadBrandData(supabase, {});
const brandMatrix = data.buildBrandMatrix(brandData);
// buildBrandMatrix returns the ROW ARRAY directly (not {rows}); measuring
// `brandMatrix.rows` produced a false zero earlier in this checkpoint.
report.brands = {
  rows: brandMatrix.length,
  with_cells: brandMatrix.filter((row) => Object.keys(row.cells || {}).length > 0).length,
  top5: brandMatrix.slice(0, 5).map((row) => row.brand_key),
};

// Changes
const changeData = await server.loadChangesData(supabase, { days: 30 });
// buildChanges also returns an array; `changes.rows` was a false zero.
const changeRows = data.buildChanges(changeData);
report.changes = {
  rows: changeRows.length,
  // buildChanges names the field `title` (the join result), not `product_title`.
  with_title: changeRows.filter((row) => row.title && row.title !== "Unknown product").length,
  sample_keys: changeRows[0] ? Object.keys(changeRows[0]) : [],
};

// Review
const reviewData = await server.loadReviewData(supabase, { view: "pending" });
const reviewRows = data.buildReviewQueue(reviewData);
const reasons = {};
for (const row of reviewRows) reasons[row.reason] = (reasons[row.reason] || 0) + 1;
report.review = {
  rows: reviewRows.length,
  reasons,
  with_titles: reviewRows.filter((row) => row.our_title && row.offer_title).length,
  with_sizes: reviewRows.filter((row) => row.our_size || row.offer_size).length,
  with_prices: reviewRows.filter((row) => row.our_price && row.offer_price).length,
  new_reason_rows: reviewRows.filter((row) => String(row.reason || "").startsWith("review_"))
    .length,
};

console.log(JSON.stringify(report, null, 2));
