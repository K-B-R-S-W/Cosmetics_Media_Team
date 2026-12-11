import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { readCheck } from "@/lib/productIntel/checks.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const result = await readCheck({ supabase: getServerSupabase(), checkId: id });
    if (!result) return NextResponse.json({ error: "Check not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    return internalError(error, { route: "product-intel/checks/[id]" });
  }
}
