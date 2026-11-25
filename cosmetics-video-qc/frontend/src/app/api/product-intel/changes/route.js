import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildChanges, buildChangesResponse } from "@/lib/productIntel/data.js";
import { loadChangesData } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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
    return NextResponse.json(buildChangesResponse(rows, params));
  } catch (error) {
    return internalError(error, { route: "product-intel/changes" });
  }
}
