import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildPriceRows, matchesByOwn, offersById, priceResponse } from "@/lib/productIntel/data.js";
import { computeKpis } from "@/lib/productIntel/kpi.js";
import { loadPriceData, trustModeFrom } from "@/lib/productIntel/server.js";
import {
  computeDataVersion,
  computePricesPayload,
  readThroughSnapshot,
} from "@/lib/productIntel/snapshots.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Price Comparison. One matching mode; `?trust=` is accepted and ignored.
 *
 * `?snapshot=1` returns the compact `prices_rows` snapshot in one payload; the
 * browser then filters, sorts and pages locally. Any other request keeps the
 * server-side paged path, which is also the fallback when the snapshot cannot
 * be produced.
 */
export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const trustMode = trustModeFrom();
    const wantsSnapshot = params.get("snapshot") === "1";

    if (wantsSnapshot) {
      const dataVersion = await computeDataVersion(supabase);
      const stored = await readThroughSnapshot(supabase, {
        kind: "prices_rows",
        trustMode,
        dataVersion,
        compute: async () => {
          const data = await loadPriceData(supabase);
          const rows = buildPriceRows({
            ownProducts: data.ownProducts,
            ownVariants: data.ownVariants,
            matches: data.matches,
            offers: data.offers,
            stores: data.stores,
            storeHealth: data.storeHealth,
            trustMode,
            exclusionReasons: data.exclusionReasons,
          });
          const kpis = computeKpis(
            data.ownVariants,
            matchesByOwn(data.matches),
            offersById(data.offers),
            {
              trustMode,
              storeHealth: data.storeHealth,
              storeIds: data.stores.map((store) => String(store.id)),
              exclusionReasons: data.exclusionReasons,
              allMatches: data.matches,
            },
          );
          return {
            ...computePricesPayload({
              rows,
              stores: data.stores.filter((store) => !store.is_own),
            }),
            verification: kpis.verification,
            matching_coverage: kpis.matching_coverage,
            trust_mode: trustMode,
          };
        },
      });
      return NextResponse.json(
        { ...stored.payload, data_version: dataVersion, served_from: stored.source },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const data = await loadPriceData(supabase);
    const rows = buildPriceRows({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      matches: data.matches,
      offers: data.offers,
      stores: data.stores,
      storeHealth: data.storeHealth,
      trustMode,
      exclusionReasons: data.exclusionReasons,
    });
    const kpis = computeKpis(
      data.ownVariants,
      matchesByOwn(data.matches),
      offersById(data.offers),
      {
        trustMode,
        storeHealth: data.storeHealth,
        storeIds: data.stores.map((store) => String(store.id)),
        exclusionReasons: data.exclusionReasons,
        allMatches: data.matches,
      },
    );
    return NextResponse.json({
      trust_mode: trustMode,
      verification: kpis.verification,
      matching_coverage: kpis.matching_coverage,
      ...priceResponse(rows, params, { stores: data.stores.filter((store) => !store.is_own) }),
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/prices" });
  }
}
