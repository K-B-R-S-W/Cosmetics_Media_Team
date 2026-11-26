import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildOverview } from "@/lib/productIntel/data.js";
import { loadOverviewData, trustModeFrom } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const data = await loadOverviewData(supabase);
    return NextResponse.json(
      buildOverview({
        ownProducts: data.ownProducts,
        ownVariants: data.ownVariants,
        matches: data.matches,
        offers: data.offers,
        stores: data.stores,
        storeHealth: data.storeHealth,
        events: data.events,
        exclusionReasons: data.exclusionReasons,
        trustMode: trustModeFrom(params),
      }),
    );
  } catch (error) {
    return internalError(error, { route: "product-intel/overview" });
  }
}
