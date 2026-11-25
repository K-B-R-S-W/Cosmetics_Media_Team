import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { stopScan } from "@/lib/productIntel/scanQueue.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request, { params }) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    const supabase = getServerSupabase();
    const scan = await stopScan({ supabase, scanId: id, userId: user.id });
    if (!scan) return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    return NextResponse.json({ scan });
  } catch (error) {
    return internalError(error, { route: "product-intel/scans/[id]/stop" });
  }
}
