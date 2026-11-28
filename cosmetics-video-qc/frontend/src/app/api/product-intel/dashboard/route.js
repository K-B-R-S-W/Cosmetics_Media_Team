import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  computeDataVersion,
  getSnapshot,
  isCurrentSchema,
  writeSnapshot,
} from "@/lib/productIntel/snapshots.js";
import { loadDashboardData } from "@/lib/productIntel/dashboard.js";
import { buildDashboardSection } from "@/lib/productIntel/data.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * CHECKPOINT 12 G: the light endpoint the Dashboard section reads.
 *
 * Hard requirements from the owner, and how each is met here:
 *
 *   light            one snapshot read on the common path; the compute path only
 *                    runs when the epoch moved.
 *   snapshot kind    "dashboard_section", written through the SAME
 *                    readThroughSnapshot helpers every other kind uses, so the
 *                    SNAPSHOT_SCHEMA_VERSION gate applies: a payload written by
 *                    older code is recomputed, never served.
 *   cannot break
 *   the Dashboard    every failure returns 200 with `available: false` and a
 *                    short reason. The client renders a quiet empty state, so a
 *                    broken Product Intel can never take the Dashboard down.
 */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const dataVersion = await computeDataVersion(supabase);

    const existing = await getSnapshot(supabase, "dashboard_section", "strict");
    if (
      existing &&
      existing.data_version === dataVersion &&
      isCurrentSchema(existing.payload) &&
      existing.payload?.available !== undefined
    ) {
      return NextResponse.json(
        { ...existing.payload, data_version: dataVersion, served_from: "snapshot" },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const data = await loadDashboardData(supabase);
    const payload = buildDashboardSection(data);
    // A payload that failed to build is still a valid "no data" answer; caching
    // it prevents a broken state from being recomputed on every Dashboard load.
    if (payload?.available !== undefined) {
      await writeSnapshot(supabase, "dashboard_section", "strict", dataVersion, payload);
    }
    return NextResponse.json(
      { ...payload, data_version: dataVersion, served_from: "computed" },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    // Deliberately 200: the Dashboard must keep working.
    internalError(error, { route: "product-intel/dashboard" });
    return NextResponse.json(
      {
        available: false,
        reason: "Product Intel is unavailable right now.",
        as_of: null,
      },
      { headers: { "cache-control": "no-store" } },
    );
  }
}
