import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { loadOverviewData, trustModeFrom } from "@/lib/productIntel/server.js";
import {
  computeDataVersion,
  computeOverviewPayload,
  readThroughSnapshot,
} from "@/lib/productIntel/snapshots.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    // `?trust=` is deliberately not read: there is one mode.
    const trustMode = trustModeFrom();
    const dataVersion = await computeDataVersion(supabase);
    const stored = await readThroughSnapshot(supabase, {
      kind: "overview",
      trustMode,
      dataVersion,
      compute: async () => {
        const data = await loadOverviewData(supabase);
        return computeOverviewPayload({
          ownProducts: data.ownProducts,
          ownVariants: data.ownVariants,
          matches: data.matches,
          offers: data.offers,
          stores: data.stores,
          storeHealth: data.storeHealth,
          events: data.events,
          exclusionReasons: data.exclusionReasons,
          trustMode,
        });
      },
    });
    return NextResponse.json(
      { ...stored.payload, data_version: dataVersion, served_from: stored.source },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return internalError(error, { route: "product-intel/overview" });
  }
}
