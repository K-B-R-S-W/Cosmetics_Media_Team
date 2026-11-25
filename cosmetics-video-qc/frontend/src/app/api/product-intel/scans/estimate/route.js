import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { estimateScan } from "@/lib/productIntel/scanQueue.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    return NextResponse.json(await estimateScan({ supabase }));
  } catch (error) {
    return internalError(error, { route: "product-intel/scans/estimate" });
  }
}
