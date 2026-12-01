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
 */
export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const offerId = params.get("offer_id") || "";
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

    if (offerId) {
      const offer =
        (stored.payload.offers || []).find((row) => String(row.id) === String(offerId)) || null;
      const history = (stored.payload.rows || []).filter(
        (event) => String(event.offer_id) === String(offerId),
      );
      return NextResponse.json({
        offer,
        snapshot_count: history[0]?.snapshot_count || 0,
        history: [...history].sort((left, right) =>
          String(left.observed_at).localeCompare(String(right.observed_at)),
        ),
        data_version: dataVersion,
        served_from: stored.source,
      });
    }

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
