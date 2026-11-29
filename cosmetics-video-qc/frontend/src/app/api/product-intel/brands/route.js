import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  brandDetail,
  buildBrandMatrix,
  buildBrandResponse,
} from "@/lib/productIntel/data.js";
import { loadBrandData, loadPriorityBrands } from "@/lib/productIntel/server.js";
import {
  computeBrandPayload,
  computeDataVersion,
  getSnapshot,
  isCurrentSchema,
  writeSnapshot,
} from "@/lib/productIntel/snapshots.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Brand Presence.
 *
 * The matrix carries every store, ours first and marked `is_own`, because "do we
 * carry this brand and how does our breadth compare" is the question the page
 * answers. The priority list comes from the `product_intel_priority_brands`
 * setting so it can be edited without a deploy.
 */
export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const brand = params.get("brand");
    const priorityBrands = await loadPriorityBrands(supabase);

    if (brand) {
      // Per-brand detail is a small read and is never snapshotted.
      const data = await loadBrandData(supabase);
      return NextResponse.json({
        brand_key: brand,
        label: brand,
        stores: brandDetail({
          brandKeyFilter: brand,
          offers: data.offers,
          stores: data.stores,
          storeHealth: data.storeHealth,
        }),
      });
    }

    // The matrix lists our store first, then the competitors.
    const isPlainFirstPage =
      !params.get("q") &&
      (params.get("carried") || "all") === "all" &&
      !params.get("store") &&
      !params.get("state") &&
      (params.get("page") || "1") === "1";

    if (!isPlainFirstPage) {
      const data = await loadBrandData(supabase);
      const stores = orderedStores(data.stores);
      const rows = buildBrandMatrix({
        ownProducts: data.ownProducts,
        ownVariants: data.ownVariants,
        offers: data.offers,
        stores,
        storeHealth: data.storeHealth,
        listings: data.listings,
      });
      return NextResponse.json({
        ...buildBrandResponse(rows, params, { stores, priorityBrands }),
        // D14.3: the quiet footnote, taken from the SAME pass that built the table.
        store_brand_exclusions: rows.store_brand_exclusions || { keys: [], labels: [], products: 0, by_key: [] },
      });
    }

    const dataVersion = await computeDataVersion(supabase);
    const existing = await getSnapshot(supabase, "brand_presence", "strict");
    if (
      existing &&
      existing.data_version === dataVersion &&
      isCurrentSchema(existing.payload)
    ) {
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
    const stores = orderedStores(data.stores);
    const rows = buildBrandMatrix({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      offers: data.offers,
      stores,
      storeHealth: data.storeHealth,
      listings: data.listings,
    });
    // D14.3: the footnote travels WITH the snapshot payload, because it is derived
    // from the same rows the matrix was built from. Putting it outside the snapshot
    // would let a cached page show an older count than its own table.
    const exclusions = rows.store_brand_exclusions || { keys: [], labels: [], products: 0, by_key: [] };
    const payload = {
      ...computeBrandPayload({
        rows,
        stores,
        priorityBrands,
        ownStoreId: stores.find((store) => store.is_own)?.id || null,
      }),
      store_brand_exclusions: exclusions,
    };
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

/** Our store first, then the competitors by domain, so the matrix is stable. */
function orderedStores(stores) {
  const own = stores.filter((store) => store.is_own);
  const competitors = stores
    .filter((store) => !store.is_own)
    .sort((left, right) => String(left.domain).localeCompare(String(right.domain)));
  return [...own, ...competitors];
}
