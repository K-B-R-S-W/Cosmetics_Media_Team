/**
 * CHECKPOINT 13 D15.3: the read-only offers contract, over EVERY price row.
 *
 * WHAT IT ASSERTS
 *   For each Price Comparison row that advertises stores, the per-product offers
 *   path (loadProductOfferData + buildProductOffers — the exact functions the
 *   GET /api/product-intel/prices/[id] route calls) must return:
 *
 *     1. at least as many offers as the row's "in stock at N of M" implies,
 *     2. an offer list whose own counts reproduce the row's N and M.
 *
 *   "In stock at N of M" is shown from `in_stock_count` and `store_count` on the
 *   row. The same two numbers are re-derived here from the offers the expansion
 *   actually renders, so the label and the list cannot disagree.
 *
 * READ-ONLY. It performs GET-shaped reads through the service client and never
 * writes, scans, or calls a mutating endpoint.
 *
 *   node --env-file=.env.local scripts/pi_offers_contract.mjs
 *
 * Exit code 0 = zero mismatches. 1 = mismatches (printed). 2 = missing env.
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)");
  process.exit(2);
}

const server = await import("../src/lib/productIntel/server.js");
const data = await import("../src/lib/productIntel/data.js");
const priceRows = await import("../src/lib/productIntel/priceRows.js");

const supabase = createClient(url, key, { auth: { persistSession: false } });

const started = Date.now();
const priceData = await server.loadPriceData(supabase);
const built = data.buildPriceRows(priceData);
const compact = priceRows.fromCompactPayload(
  priceRows.toCompactPayload({
    rows: built,
    stores: priceData.stores.filter((store) => !store.is_own),
  }),
);

const rowsWithStores = compact.rows.filter((row) => (row.store_count || 0) > 0);
const failures = [];
const samples = [];
let checked = 0;

for (const row of rowsWithStores) {
  checked += 1;
  const detail = await server.loadProductOfferData(supabase, row.id);
  if (!detail.product) {
    failures.push({
      id: row.id,
      name: row.name,
      cause: "product_missing",
      row: { store_count: row.store_count, in_stock_count: row.in_stock_count },
    });
    continue;
  }

  const offers = data.buildProductOffers({
    product: detail.product,
    variants: detail.variants,
    matches: detail.matches,
    offers: detail.offers,
    stores: detail.stores,
    storeHealth: detail.storeHealth,
    trustMode: "strict",
    exclusionReasons: detail.exclusionReasons,
  });

  const rendered = offers.variants.flatMap((variant) => variant.offers || []);
  // The numbers the EXPANSION shows, derived from the offers it renders.
  const renderedStores = new Set(rendered.map((offer) => String(offer.store_id)));
  const renderedInStock = new Set(
    rendered.filter((offer) => offer.available).map((offer) => String(offer.store_id)),
  );

  const rowStoreCount = Number(row.store_count || 0);
  const rowInStock = Number(row.in_stock_count || 0);

  const problems = [];
  if (rendered.length === 0 && rowStoreCount > 0) {
    problems.push("no offers rendered while the row advertises stores");
  }
  if (renderedStores.size !== rowStoreCount) {
    problems.push(
      `store count disagrees: row says ${rowStoreCount}, the offers render ${renderedStores.size}`,
    );
  }
  if (renderedInStock.size !== rowInStock) {
    problems.push(
      `in-stock count disagrees: row says ${rowInStock}, the offers render ${renderedInStock.size}`,
    );
  }

  if (problems.length) {
    const record = {
      id: row.id,
      name: row.name,
      cause: problems.join("; "),
      row: { store_count: rowStoreCount, in_stock_count: rowInStock },
      rendered: {
        offers: rendered.length,
        stores: renderedStores.size,
        in_stock_stores: renderedInStock.size,
      },
      matches: detail.matches.length,
      offers_fetched: detail.offers.length,
      variants: detail.variants.length,
    };
    failures.push(record);
    if (samples.length < 8) samples.push(record);
  }
}

const report = {
  rows_total: compact.rows.length,
  rows_with_stores: rowsWithStores.length,
  rows_checked: checked,
  mismatch_count: failures.length,
  mismatch_rate_pct: checked ? Math.round((failures.length * 10000) / checked) / 100 : 0,
  causes: failures.reduce((acc, item) => {
    const cause = item.cause.split(":")[0];
    acc[cause] = (acc[cause] || 0) + 1;
    return acc;
  }, {}),
  samples,
  duration_ms: Date.now() - started,
};

console.log(JSON.stringify(report, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
