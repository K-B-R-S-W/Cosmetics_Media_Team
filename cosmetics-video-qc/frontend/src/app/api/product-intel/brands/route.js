import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  brandDetail,
  buildBrandMatrix,
  buildBrandResponse,
} from "@/lib/productIntel/data.js";
import { loadBrandData } from "@/lib/productIntel/server.js";
import {
  computeBrandPayload,
  computeDataVersion,
  getSnapshot,
  readThroughSnapshot,
  writeSnapshot,
} from "@/lib/productIntel/snapshots.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const brand = params.get("brand");

    if (brand) {
      // Per-brand detail is a small read and is never snapshotted.
      const data = await loadBrandData(supabase);
      return NextResponse.json({
        brand_key: brand,
        stores: brandDetail({
          brandKeyFilter: brand,
          offers: data.offers,
          stores: data.stores.filter((store) => !store.is_own),
        }),
      });
    }

    // Filters and pagination apply to the snapshot; only the first page with no
    // filters is stored, because that is what Overview and prefetch request.
    const isPlainFirstPage =
      !params.get("q") &&
      (params.get("carried") || "all") === "all" &&
      !params.get("store") &&
      !params.get("state") &&
      (params.get("page") || "1") === "1";

    if (!isPlainFirstPage) {
      const data = await loadBrandData(supabase);
      const competitorStores = data.stores.filter((store) => !store.is_own);
      const rows = buildBrandMatrix({
        ownProducts: data.ownProducts,
        ownVariants: data.ownVariants,
        offers: data.offers,
        stores: competitorStores,
        storeHealth: data.storeHealth,
        listings: data.listings,
      });
      return NextResponse.json(buildBrandResponse(rows, params, { stores: competitorStores }));
    }

    const dataVersion = await computeDataVersion(supabase);
    const existing = await getSnapshot(supabase, "brand_presence", "strict");
    if (existing && existing.data_version === dataVersion) {
      return NextResponse.json({
        ...existing.payload,
        page: 1,
        pageSize: 50,
        pages: Math.max(1, Math.ceil((existing.payload.total || 0) / 50)),
        data_version: dataVersion,
        served_from: "snapshot",
      });
    }

    const data = await loadBrandData(supabase);
    const competitorStores = data.stores.filter((store) => !store.is_own);
    const rows = buildBrandMatrix({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      offers: data.offers,
      stores: competitorStores,
      storeHealth: data.storeHealth,
      listings: data.listings,
    });
    const payload = computeBrandPayload({ rows, stores: competitorStores });
    try {
      await writeSnapshot(supabase, "brand_presence", "strict", dataVersion, payload);
    } catch {
      // Snapshot writes are best-effort; the live payload is returned anyway.
    }
    return NextResponse.json({
      ...payload,
      page: 1,
      pageSize: 50,
      pages: Math.max(1, Math.ceil((payload.total || 0) / 50)),
      data_version: dataVersion,
      served_from: "live",
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/brands" });
  }
}
