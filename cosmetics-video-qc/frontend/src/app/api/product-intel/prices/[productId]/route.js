import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildProductOffers } from "@/lib/productIntel/data.js";
import { loadProductOfferData, trustModeFrom } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Offers for one product, fetched when a Price Comparison row is expanded.
 * Keeping them out of the list response is what brings the page payload under
 * the size target; the values themselves are unchanged.
 */
export async function GET(request, { params }) {
  try {
    const { productId } = await params;
    const supabase = getServerSupabase();
    const searchParams = new URL(request.url).searchParams;
    const data = await loadProductOfferData(supabase, productId);
    if (!data.product) {
      return NextResponse.json({ error: "Product not found" }, { status: 404 });
    }
    return NextResponse.json(
      buildProductOffers({
        product: data.product,
        variants: data.variants,
        matches: data.matches,
        offers: data.offers,
        stores: data.stores,
        storeHealth: data.storeHealth,
        trustMode: trustModeFrom(searchParams),
        exclusionReasons: data.exclusionReasons,
      }),
    );
  } catch (error) {
    return internalError(error, { route: "product-intel/prices/[productId]" });
  }
}
