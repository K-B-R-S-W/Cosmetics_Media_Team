import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildStoreHealth, buildStoresView, loadScans, loadStoreScans, loadStores } from "@/lib/productIntel/data.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [stores, storeScans, scans] = await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadScans(supabase, 30),
    ]);
    const storeHealth = buildStoreHealth(stores, storeScans);
    return NextResponse.json({
      ...buildStoresView({ stores, storeHealth, scans, storeScans }),
      apify_cap_usd: 0,
      wake_enabled: false,
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/stores" });
  }
}
