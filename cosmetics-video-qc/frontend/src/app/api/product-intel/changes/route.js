import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildChanges, buildChangesResponse } from "@/lib/productIntel/data.js";
import { loadChangesData, trackedUrlCounts } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// A store with fewer than this many tracked URLs is tracking a small slice of
// its catalogue, so a price-change view that looks empty must say why.
const SMALL_TRACKED_SLICE = 50;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const offerId = params.get("offer_id") || "";
    const data = await loadChangesData(supabase);
    const rows = buildChanges({
      events: data.events,
      offers: data.offers,
      matches: data.matches,
      stores: data.stores,
      storeScans: data.storeScans,
      offerId: offerId || null,
    });
    if (offerId) {
      const offer = data.offers.find((row) => String(row.id) === String(offerId)) || null;
      return NextResponse.json({
        offer,
        snapshot_count: rows[0]?.snapshot_count || 0,
        history: [...rows].sort((left, right) => String(left.observed_at).localeCompare(String(right.observed_at))),
      });
    }
    // Stores whose tracked slice is small enough that an empty or short Changes
    // list is expected. Read-only; it never changes which URLs are tracked.
    const counts = await trackedUrlCounts(
      supabase,
      data.stores.map((store) => String(store.id)),
    );
    const smallSlices = data.stores
      .filter((store) => !store.is_own)
      .map((store) => ({
        store_id: String(store.id),
        domain: store.domain,
        tracked_urls: counts[String(store.id)] ?? 0,
      }))
      .filter((store) => store.tracked_urls < SMALL_TRACKED_SLICE)
      .sort((left, right) => left.tracked_urls - right.tracked_urls);
    return NextResponse.json({
      ...buildChangesResponse(rows, params),
      tracked_small_slices: smallSlices,
      tracked_note: "tracked from verified matches only",
      small_slice_threshold: SMALL_TRACKED_SLICE,
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/changes" });
  }
}
