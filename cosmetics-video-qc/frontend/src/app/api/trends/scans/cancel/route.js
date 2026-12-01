import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { cancelQueuedTrendScan } from "@/lib/trends/cancel.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Cancel a queued Trends scan.
 *
 * A queued row can always be stopped: nothing has been spent. A running scan is
 * refused (409) because the actor call is already in flight; it finishes under
 * the worker's short deadline and its real cost is recorded.
 */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const runId = String(body.runId || "").trim();
    if (!runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });

    const supabase = getServerSupabase();
    const result = await cancelQueuedTrendScan({ supabase, runId, user });

    if (result.error === "not_found") {
      return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    }
    if (result.error === "not_queued") {
      return NextResponse.json(
        {
          error: "Only a queued scan can be cancelled.",
          status: result.status || "running",
        },
        { status: 409 },
      );
    }
    return NextResponse.json({ run: result.run, jobsClosed: result.jobsClosed });
  } catch (error) {
    return internalError(error, { route: "trends/scans/cancel" });
  }
}
