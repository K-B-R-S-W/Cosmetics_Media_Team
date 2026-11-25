import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { brandDetail, buildBrandMatrix, buildBrandResponse } from "@/lib/productIntel/data.js";
import { loadBrandData } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const brand = params.get("brand") || "";
    const data = await loadBrandData(supabase);
    const competitorStores = data.stores.filter((store) => !store.is_own);
    if (brand) {
      return NextResponse.json({
        brand_key: brand,
        stores: brandDetail({ brandKeyFilter: brand, offers: data.offers, stores: competitorStores }),
      });
    }
    const rows = buildBrandMatrix({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      offers: data.offers,
      stores: competitorStores,
      storeHealth: data.storeHealth,
      listings: data.listings,
    });
    return NextResponse.json(buildBrandResponse(rows, params, { stores: competitorStores }));
  } catch (error) {
    return internalError(error, { route: "product-intel/brands" });
  }
}
