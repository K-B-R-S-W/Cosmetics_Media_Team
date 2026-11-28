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
 * CHECKPOINT 13 D15.1: the snapshot cache is now FULLY optional.
 *
 * Hard requirements from the owner, and how each is met here:
 *
 *   light            one snapshot read on the common path; the compute path only
 *                    runs when the epoch moved.
 *   snapshot kind    "dashboard_section". Migration 040's kind CHECK lists only
 *                    ('overview','brand_presence'), so until migration 049 is
 *                    applied the WRITE is rejected by the database. 040's own
 *                    design note says a failed snapshot write must fall back to
 *                    the live compute, and it now does: the read and the write
 *                    each have their own try/catch, so a cache failure can only
 *                    cost a cache hit, never the answer.
 *   cannot break
 *   the Dashboard    every failure returns 200 with `available: false` and a
 *                    short reason. The client renders a quiet empty state, so a
 *                    broken Product Intel can never take the Dashboard down.
 */

// The compute path is light, so a cache that cannot be written is acceptable.
// Logged once per process rather than on every Dashboard load.
let cacheWarningLogged = false;
function warnCacheFailure(operation, error) {
  if (cacheWarningLogged) return;
  cacheWarningLogged = true;
  console.warn(
    `[product-intel/dashboard] snapshot ${operation} failed (the live compute is still served): ${
      error?.message || error
    }`,
  );
}

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const dataVersion = await computeDataVersion(supabase);

    // A cache READ failure must not fail the request: fall through to compute.
    let existing = null;
    try {
      existing = await getSnapshot(supabase, "dashboard_section", "strict");
    } catch (error) {
      warnCacheFailure("read", error);
    }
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
    // The write is attempted but NEVER allowed to fail the response.
    if (payload?.available !== undefined) {
      try {
        await writeSnapshot(supabase, "dashboard_section", "strict", dataVersion, payload);
      } catch (error) {
        warnCacheFailure("write", error);
      }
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
