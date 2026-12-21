import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildChanges, buildChangesResponse } from "@/lib/productIntel/data.js";
import {
  loadChangesData,
  trackedUrlCounts,
  trustModeFrom,
} from "@/lib/productIntel/server.js";
import { computeDataVersion, readThroughSnapshot } from "@/lib/productIntel/snapshots.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// A store with fewer than this many tracked URLs is tracking a small slice of
// its catalogue, so a price-change view that looks empty must say why.
const SMALL_TRACKED_SLICE = 50;

async function offerHistory(supabase, offerId) {
  const [offer, events] = await Promise.all([
    supabase
      .from("product_intel_offers")
      .select("title,source_url,created_at,observed_at,effective_price_lkr,stock_state")
      .eq("id", offerId)
      .limit(1),
    supabase
      .from("product_intel_events")
      .select("event_type,previous_value,current_value,observed_at")
      .eq("offer_id", offerId)
      .order("observed_at", { ascending: true })
      .limit(500),
  ]);
  if (offer.error) throw offer.error;
  if (events.error) throw events.error;
  return { offer: offer.data?.[0] || null, history: events.data || [] };
}

/**
 * Price Changes.
 *
 * The event rows and the per-store small-slice counts are the expensive read:
 * every event in the window, the offers they reference, and which of those
 * offers is verified. All of it is derived only from data the data_version
 * already covers, so it is built once per version and reused until it moves.
 * A second request at an unchanged version issues NO query at all.
 *
 * The response is filtered and paged from the cached rows with the same
 * functions as before, so a cached and a computed response cannot disagree.
 *
 * `?offer_id=` is one offer's history: two narrow reads, on click only.
 */
export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const offerId = params.get("offer_id") || "";
    if (offerId) return NextResponse.json(await offerHistory(supabase, offerId));
    const dataVersion = await computeDataVersion(supabase);
    const stored = await readThroughSnapshot(supabase, {
      kind: "changes_rows",
      trustMode: trustModeFrom(),
      dataVersion,
      compute: async () => {
        const data = await loadChangesData(supabase);
        const rows = buildChanges({
          events: data.events,
          offers: data.offers,
          matches: data.matches,
          stores: data.stores,
          storeScans: data.storeScans,
          ownVariants: data.ownVariants,
        });
        // Stores whose tracked slice is small enough that an empty or short
        // Changes list is expected. Read-only; it never changes which URLs are
        // tracked.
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
        return { rows, offers: data.offers, small_slices: smallSlices };
      },
    });

    return NextResponse.json({
      ...buildChangesResponse(stored.payload.rows || [], params),
      tracked_small_slices: stored.payload.small_slices || [],
      tracked_note: "tracked from verified matches only",
      small_slice_threshold: SMALL_TRACKED_SLICE,
      data_version: dataVersion,
      served_from: stored.source,
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/changes" });
  }
}
