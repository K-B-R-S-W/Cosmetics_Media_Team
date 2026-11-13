import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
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

    const rawUrl = typeof publishedPostUrl === "string" ? publishedPostUrl.trim() : "";
    if (!rawUrl) {
      return NextResponse.json(
        { error: "publishedPostUrl is required" },
        { status: 400 }
      );
    }
    if (rawUrl.length > 2048) {
      return NextResponse.json(
        { error: "publishedPostUrl must be at most 2048 characters" },
        { status: 400 }
      );
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      parsedUrl = null;
    }
    if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
      return NextResponse.json(
        { error: "publishedPostUrl must be an http(s) URL" },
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
      if (fetchErr) return internalError(fetchErr, { route: "prediction/link-post" });
      return NextResponse.json({ error: "Prediction run not found" }, { status: 404 });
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

    const { data: updated, error: updateErr } = await supabase
      .from("prediction_runs")
      .update({
        published_post_url: rawUrl,
        published_platform_post_id: publishedPlatformPostId ? String(publishedPlatformPostId).trim() : null,
        published_at: publishIso,
        post_linked_at: now,
        is_link_locked: true,
      })
      .eq("id", run.id)
      // A row is unlinked when the URL is NULL or an empty/whitespace string,
      // and unlocked when is_link_locked is false or NULL. Two `.or()` calls are
      // ANDed by PostgREST.
      .or("published_post_url.is.null,published_post_url.eq.")
      .or("is_link_locked.is.false,is_link_locked.is.null")
      .select("id");

    if (updateErr) {
      return internalError(updateErr, { route: "prediction/link-post" });
    }
    if (!updated?.length) {
      return NextResponse.json(
        {
          error: "Video is already linked to a published post. Admin override required to unlink.",
          isLocked: true,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      predictionRunId: run.id,
      jobId: run.job_id,
      publishedPostUrl: rawUrl,
      publishedPlatformPostId: publishedPlatformPostId ? String(publishedPlatformPostId).trim() : null,
      publishedAt: publishIso,
      postLinkedAt: now,
      isLinkLocked: true,
    });
  } catch (err) {
    return internalError(err, { route: "prediction/link-post" });
  }
}
