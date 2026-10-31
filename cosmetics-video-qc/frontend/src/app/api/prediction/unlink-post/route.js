import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { authorizeAdminRequest, consumeAdminAuthAttempt } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      predictionRunId = null,
      jobId = null,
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

    let query = supabase.from("prediction_runs").select("*");
    if (predictionRunId) {
      query = query.eq("id", predictionRunId);
    } else {
      query = query.eq("job_id", jobId).order("created_at", { ascending: false }).limit(1);
    }

    const { data: run, error: fetchErr } = await query.maybeSingle();

    if (fetchErr || !run) {
      return NextResponse.json(
        { error: fetchErr ? fetchErr.message : "Prediction run not found" },
        { status: 404 }
      );
    }

    const { data: unlinkRows, error: unlinkErr } = await supabase.rpc(
      "unlink_prediction_post",
      {
        p_prediction_run_id: run.id,
        p_delete_actuals: Boolean(deleteActuals),
      }
    );

    if (unlinkErr) {
      return NextResponse.json(
        { error: `Failed to unlink post: ${unlinkErr.message}` },
        { status: 500 }
      );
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
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
