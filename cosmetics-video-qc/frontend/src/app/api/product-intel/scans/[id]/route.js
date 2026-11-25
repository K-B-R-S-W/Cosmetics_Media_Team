import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { scanProgress } from "@/lib/productIntel/scanQueue.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const supabase = getServerSupabase();
    const result = await scanProgress({ supabase, scanId: id });
    if (!result.scan) return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    return internalError(error, { route: "product-intel/scans/[id]" });
  }
}
