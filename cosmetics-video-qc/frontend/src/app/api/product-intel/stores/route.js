import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  buildStoreHealth,
  buildStoresView,
  loadFeedCheckpoints,
  loadScanJobs,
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
 *
 * CHECKPOINT 13 D15.4: this response also carries the two counts the page header
 * prints. They used to come from nothing at all: `verifiedMatches` was never
 * passed to the header, so it always rendered "no verified matches yet", and the
 * competitor count fell back to its initial 0 whenever this request had not
 * resolved yet. Both are now measured here, where the header already reads.
 *
 * Both counts are HEAD counts on indexed predicates, so this adds one round trip
 * that returns a number, not a table scan. A count that cannot be read is null,
 * never 0: an unknown is printed as "—" so it can never be mistaken for a real
 * zero.
 */
async function countVerifiedMatches(supabase) {
  try {
    const { count, error } = await supabase
      .from("product_intel_matches")
      .select("id", { count: "exact", head: true })
      .eq("state", "accepted")
      .in("confidence", ["barcode_verified", "confirmed"]);
    if (error) throw error;
    return Number.isFinite(Number(count)) ? Number(count) : null;
  } catch {
    return null;
  }
}

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [stores, storeScans, scans, jobs, checkpoints] = await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadScans(supabase),
      loadScanJobs(supabase),
      loadFeedCheckpoints(supabase),
    ]);
    const storeHealth = buildStoreHealth(stores, storeScans);
    const [tracked, verifiedMatches] = await Promise.all([
      trackedUrlCounts(
        supabase,
        stores.map((store) => String(store.id)),
      ),
      countVerifiedMatches(supabase),
    ]);
    const view = buildStoresView({
      stores,
      storeHealth,
      scans,
      storeScans,
      jobs,
      checkpoints,
    });
    // The count is attached to each row so a single response answers both the
    // Scan popup (per-store tracked URLs) and any other surface that needs it.
    const rows = view.stores.map((row) => ({
      ...row,
      tracked_urls: tracked[String(row.id)] || 0,
    }));
    // The competitor count is the same predicate the header's own label used:
    // enabled, not our own store.
    const competitorCount = rows.filter(
      (row) => !row.is_own && row.is_enabled !== false,
    ).length;
    return NextResponse.json({
      ...view,
      stores: rows,
      tracked_urls: tracked,
      tracked_note: "tracked from verified matches only",
      counts: {
        verified_matches: verifiedMatches,
        competitors: competitorCount,
      },
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/stores" });
  }
}
