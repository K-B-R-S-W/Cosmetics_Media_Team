import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  brandDetail,
  buildBrandMatrix,
  buildBrandResponse,
  loadStores,
} from "@/lib/productIntel/data.js";
import { loadBrandData, loadPriorityBrands } from "@/lib/productIntel/server.js";
import {
  BRAND_RULE_VERSION,
  computeBrandPayload,
  computeDataVersion,
  getSnapshot,
  isCurrentBrandRule,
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
 *
 * CHECKPOINT 15 A1: the snapshot is only served when it was produced by the CURRENT
 * row-selection rule. A payload that dropped store-name brands, or one written
 * before any exclusion existed, both look structurally valid, so `isCurrentBrandRule`
 * is checked explicitly and a stale table is recomputed rather than shown.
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

    // CHECKPOINT 15 A1/A2: there is now ONE path for the matrix.
    //
    // Before this, the route had two: a "plain first page" branch served the stored
    // payload verbatim, and every other request recomputed. That split is exactly
    // how the store-name rows survived a fix — the stale payload was served by the
    // first branch while the second branch was correct — and it also meant the plain
    // page bypassed the group, the sort and the page size, returning all 844 rows.
    //
    // The snapshot is still used, but only as the SOURCE of the full row set: every
    // response, cached or computed, goes through buildBrandResponse, so a parameter
    // cannot be honoured on one path and ignored on the other.
    const dataVersion = await computeDataVersion(supabase);
    const existing = await getSnapshot(supabase, "brand_presence", "strict");
    if (
      existing &&
      existing.data_version === dataVersion &&
      isCurrentSchema(existing.payload) &&
      isCurrentBrandRule(existing.payload)
    ) {
      const stores = orderedStores(await loadStores(supabase));
      return NextResponse.json({
        ...buildBrandResponse(existing.payload.rows || [], params, {
          stores,
          priorityBrands,
        }),
        brand_rule_version: BRAND_RULE_VERSION,
        store_brand_exclusions: existing.payload.store_brand_exclusions || {
          keys: [],
          labels: [],
          products: 0,
          by_key: [],
        },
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
    // CHECKPOINT 15 A1: `computeBrandPayload` now stamps the rule version and carries
    // the exclusions, so this block no longer assembles them by hand.
    const payload = computeBrandPayload({
      rows,
      stores,
      priorityBrands,
      ownStoreId: stores.find((store) => store.is_own)?.id || null,
    });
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
