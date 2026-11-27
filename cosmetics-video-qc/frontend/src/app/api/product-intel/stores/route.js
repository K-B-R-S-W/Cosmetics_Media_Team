import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  buildStoreHealth,
  buildStoresView,
  loadScans,
  loadStoreScans,
  loadStores,
} from "@/lib/productIntel/data.js";
import { trackedUrlCounts } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Stores & Scans.
 *
 * The tracked URL count is the number of distinct offers in this store that have
 * a verified match (barcode-verified or confirmed). It is read-only and comes
 * from the same rows the rest of Product Intel shows, so the number cannot drift
 * from what tracked mode would actually fetch.
 */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [stores, storeScans, scans] = await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadScans(supabase),
    ]);
    const storeHealth = buildStoreHealth(stores, storeScans);
    const tracked = await trackedUrlCounts(
      supabase,
      stores.map((store) => String(store.id)),
    );
    const view = buildStoresView({ stores, storeHealth, scans, storeScans });
    // The count is attached to each row so a single response answers both the
    // Scan popup (per-store tracked URLs) and any other surface that needs it.
    const rows = view.stores.map((row) => ({
      ...row,
      tracked_urls: tracked[String(row.id)] || 0,
    }));
    return NextResponse.json({
      ...view,
      stores: rows,
      tracked_urls: tracked,
      tracked_note: "tracked from verified matches only",
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/stores" });
  }
}
