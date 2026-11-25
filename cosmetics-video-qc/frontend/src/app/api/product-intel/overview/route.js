import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildOverview, loadEvents } from "@/lib/productIntel/data.js";
import { loadKpiData, trustModeFrom } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const data = await loadKpiData(supabase);
    const events = await loadEvents(supabase, { limit: 60 });
    const overview = buildOverview({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      matches: data.matches,
      offers: data.offers,
      stores: data.stores,
      storeHealth: data.storeHealth,
      events,
      exclusionReasons: data.exclusionReasons,
      trustMode: trustModeFrom(params),
    });
    return NextResponse.json(overview);
  } catch (error) {
    return internalError(error, { route: "product-intel/overview" });
  }
}
