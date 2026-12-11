import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { readSearch } from "@/lib/productIntel/search.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const result = await readSearch({ supabase: getServerSupabase(), searchId: id });
    if (!result) return NextResponse.json({ error: "Search not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    return internalError(error, { route: "product-intel/searches/[id]" });
  }
}
