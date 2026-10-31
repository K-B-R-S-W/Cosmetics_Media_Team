import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      predictionRunId = null,
      jobId = null,
      publishedPostUrl = "",
      publishedPlatformPostId = null,
      publishedAt = null,
    } = body;

    if (!publishedPostUrl || !publishedPostUrl.trim()) {
      return NextResponse.json(
        { error: "publishedPostUrl is required" },
        { status: 400 }
      );
    }

    if (!predictionRunId && !jobId) {
      return NextResponse.json(
        { error: "Either predictionRunId or jobId is required" },
        { status: 400 }
      );
    }

    const supabase = getServerSupabase();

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

    if (run.run_type !== "automated_post_qc") {
      return NextResponse.json(
        { error: "Only automated_post_qc prediction runs can be linked to published posts (What-If scenarios cannot be linked)." },
        { status: 400 }
      );
    }

    if ((run.published_post_url && run.published_post_url.trim()) || run.is_link_locked) {
      return NextResponse.json(
        {
          error: "Video is already linked to a published post. Admin override required to unlink.",
          isLocked: true,
          currentUrl: run.published_post_url,
          linkedAt: run.post_linked_at,
          publishedAt: run.published_at,
        },
        { status: 409 }
      );
    }

    const now = new Date().toISOString();
    let publishIso = now;
    if (publishedAt) {
      try {
        const parsed = new Date(publishedAt);
        if (!isNaN(parsed.getTime())) {
          publishIso = parsed.toISOString();
        }
      } catch (_) {}
    }

    const { error: updateErr } = await supabase
      .from("prediction_runs")
      .update({
        published_post_url: publishedPostUrl.trim(),
        published_platform_post_id: publishedPlatformPostId ? String(publishedPlatformPostId).trim() : null,
        published_at: publishIso,
        post_linked_at: now,
        is_link_locked: true,
      })
      .eq("id", run.id);

    if (updateErr) {
      return NextResponse.json(
        { error: `Failed to link post: ${updateErr.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      predictionRunId: run.id,
      jobId: run.job_id,
      publishedPostUrl: publishedPostUrl.trim(),
      publishedPlatformPostId: publishedPlatformPostId ? String(publishedPlatformPostId).trim() : null,
      publishedAt: publishIso,
      postLinkedAt: now,
      isLinkLocked: true,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
