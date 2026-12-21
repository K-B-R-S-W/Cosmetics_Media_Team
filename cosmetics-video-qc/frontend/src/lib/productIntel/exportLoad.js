// Product Intel export: read everything the workbook needs and build its row sets.
//
// SERVER ONLY (it reads the database). Kept out of the route file so a test can run
// the whole read-and-build path against a fake client. Read-only: nothing is written.

import { buildBrandMatrix, buildPriceRows } from "./data.js";
import { EXPORT_WINDOW_DAYS, buildExportData } from "./exportRows.js";
import { loadBrandData, loadEventsSince, loadPriceData, trustModeFrom } from "./server.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Our store first, then the competitors by domain, so the columns are stable. */
export function orderedStores(stores) {
  const own = stores.filter((store) => store.is_own);
  const competitors = stores
    .filter((store) => !store.is_own)
    .sort((left, right) => String(left.domain).localeCompare(String(right.domain)));
  return [...own, ...competitors];
}

/**
 * The export's three row sets. The numbers come from the same builders as the
 * Price Comparison, Brand Presence and Price Changes tabs (data.js), so the file
 * cannot disagree with the screen.
 */
export async function loadExportData(supabase, now = Date.now()) {
  const since = new Date(now - EXPORT_WINDOW_DAYS * DAY_MS).toISOString();
  const [core, brandData] = await Promise.all([loadPriceData(supabase), loadBrandData(supabase)]);
  const events = await loadEventsSince(supabase, since, core.stores);

  const priceRows = buildPriceRows({
    ownProducts: core.ownProducts,
    ownVariants: core.ownVariants,
    matches: core.matches,
    offers: core.offers,
    stores: core.stores,
    storeHealth: core.storeHealth,
    trustMode: trustModeFrom(),
    exclusionReasons: core.exclusionReasons,
    now,
  });

  const stores = orderedStores(brandData.stores);
  const matrix = buildBrandMatrix({
    ownProducts: brandData.ownProducts,
    ownVariants: brandData.ownVariants,
    offers: brandData.offers,
    stores,
    storeHealth: brandData.storeHealth,
    listings: brandData.listings,
  });

  return buildExportData({
    priceRows,
    matrix,
    stores,
    storeHealth: brandData.storeHealth,
    ownProducts: brandData.ownProducts,
    ownVariants: brandData.ownVariants,
    events,
    now,
  });
}
