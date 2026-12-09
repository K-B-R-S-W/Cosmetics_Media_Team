import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { authorizeAdminRequest, consumeAdminAuthAttempt } from "@/lib/adminAuth";
import { resolvePredictionRun } from "@/lib/predictionRunLookup";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      predictionRunId = null,
      jobId = null,
      platform = null,
      deleteActuals = false,
    } = body;

    const supabase = getServerSupabase();
    const auth = await authorizeAdminRequest(request, {
      rateLimit: (attempt) => consumeAdminAuthAttempt(supabase, attempt),
    });
    if (!auth.ok) {
      const headers = auth.retryAfter ? { "Retry-After": String(auth.retryAfter) } : undefined;
      return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
    }

    if (!predictionRunId && !jobId) {
      return NextResponse.json(
        { error: "Either predictionRunId or jobId is required" },
        { status: 400 }
      );
    }

    const { data: run, error: fetchErr } = await resolvePredictionRun(supabase, {
      predictionRunId,
      jobId,
      platform,
    });

    if (fetchErr || !run) {
      if (fetchErr?.code === "AMBIGUOUS_PREDICTION_RUN") {
        return NextResponse.json(
          { error: "Multiple platform prediction runs exist for this job; specify predictionRunId or platform." },
          { status: 400 },
        );
      }
      if (fetchErr) return internalError(fetchErr, { route: "prediction/unlink-post" });
      return NextResponse.json({ error: "Prediction run not found" }, { status: 404 });
    }

    const { data: unlinkRows, error: unlinkErr } = await supabase.rpc(
      "unlink_prediction_post",
      {
        p_prediction_run_id: run.id,
        p_delete_actuals: Boolean(deleteActuals),
      }
    );

    if (unlinkErr) {
      return internalError(unlinkErr, { route: "prediction/unlink-post" });
    }
    const result = unlinkRows?.[0];
    if (!result) {
      return NextResponse.json({ error: "Prediction run no longer exists" }, { status: 404 });
    }
    const previousUrl = result.previous_url;
    const previousLinkedAt = result.previous_linked_at;
    const actualsDeletedCount = Number(result.actuals_deleted || 0);

    console.warn("[AUDIT: POST_UNLINK]", {
      predictionRunId: run.id,
      hadPreviousUrl: Boolean(previousUrl),
      previousLinkedAt,
      actualsDeleted: actualsDeletedCount > 0,
      actualsDeletedCount,
      timestamp: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      message: "Post unlinked successfully.",
      predictionRunId: run.id,
      previousUrl,
      actualsDeleted: actualsDeletedCount > 0,
      actualsDeletedCount,
    });
  } catch (err) {
    return internalError(err, { route: "prediction/unlink-post" });
  }
}
