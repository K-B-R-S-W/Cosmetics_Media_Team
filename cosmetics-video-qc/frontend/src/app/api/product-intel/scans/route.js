import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildStoreHealth, buildStoresView, loadScanJobs, loadScans, loadStoreScans, loadStores } from "@/lib/productIntel/data.js";
import { enqueueScan, ScanRequestError } from "@/lib/productIntel/scanQueue.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [stores, storeScans, scans, jobs] = await Promise.all([
      loadStores(supabase),
      loadStoreScans(supabase),
      loadScans(supabase, 30),
      loadScanJobs(supabase, 200),
    ]);
    const storeHealth = buildStoreHealth(stores, storeScans);
    return NextResponse.json(
      buildStoresView({ stores, storeHealth, scans, storeScans, jobs }).scans,
    );
  } catch (error) {
    return internalError(error, { route: "product-intel/scans" });
  }
}

export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    const supabase = getServerSupabase();
    const result = await enqueueScan({
      supabase,
      userId: user.id,
      storeIds: Array.isArray(body.storeIds) ? body.storeIds : [],
      mode: body.mode || "full_catalogue",
      scope: body.scope || "full_catalogue",
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof ScanRequestError) {
      return NextResponse.json({ error: "Scan request rejected" }, { status: error.status });
    }
    return internalError(error, { route: "product-intel/scans" });
  }
}
