import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildReviewQueue, buildReviewResponse } from "@/lib/productIntel/data.js";
import { loadReviewData } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const data = await loadReviewData(supabase);
    const rows = buildReviewQueue({
      matches: data.pending,
      ownVariants: data.ownVariants,
      ownProducts: data.ownProducts,
      offers: data.offers,
      stores: data.stores,
    });
    return NextResponse.json(buildReviewResponse(rows, params));
  } catch (error) {
    return internalError(error, { route: "product-intel/review" });
  }
}
