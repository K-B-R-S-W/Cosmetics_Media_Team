import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { resolvePredictionRun } from "@/lib/predictionRunLookup";
import {
  buildCheckpointJobSpecs,
  canonicalCheckpointPlatform,
  isUrlHostMatchingPlatform,
  postUrlProblem,
} from "@/lib/checkpointPolicy";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      predictionRunId = null,
      jobId = null,
      platform = null,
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

    if (typeof publishedAt !== "string" || !publishedAt.trim()) {
      return NextResponse.json(
        { error: "publishedAt is required and must be a valid date string" },
        { status: 400 }
      );
    }
    const parsedPublishDate = new Date(publishedAt);
    if (Number.isNaN(parsedPublishDate.getTime())) {
      return NextResponse.json(
        { error: "publishedAt must be a valid date" },
        { status: 400 }
      );
    }
    if (parsedPublishDate.getTime() > Date.now() + 5 * 60 * 1000) {
      return NextResponse.json(
        { error: "publishedAt cannot be more than 5 minutes in the future" },
        { status: 400 }
      );
    }
    const publishIso = parsedPublishDate.toISOString();

    const supabase = getServerSupabase();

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
      if (fetchErr) return internalError(fetchErr, { route: "prediction/link-post" });
      return NextResponse.json({ error: "Prediction run not found" }, { status: 404 });
    }

    if (run.run_type !== "automated_post_qc") {
      return NextResponse.json(
        { error: "Only automated_post_qc prediction runs can be linked to published posts (What-If scenarios cannot be linked)." },
        { status: 400 }
      );
    }

    const expectedPlatform = canonicalCheckpointPlatform(run.platform);
    if (!expectedPlatform) {
      return NextResponse.json(
        { error: `Cannot link post: unrecognised platform (${run.platform || "missing"}).` },
        { status: 400 },
      );
    }
    if (!isUrlHostMatchingPlatform(parsedUrl, expectedPlatform)) {
      return NextResponse.json(
        {
          error: `URL host (${parsedUrl.hostname}) does not match this prediction's platform (${expectedPlatform}). Please paste a ${expectedPlatform} post URL.`,
        },
        { status: 400 },
      );
    }

    const urlProblem = postUrlProblem(parsedUrl, expectedPlatform);
    if (urlProblem) {
      return NextResponse.json({ error: urlProblem }, { status: 400 });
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
    const cleanPlatformPostId = publishedPlatformPostId ? String(publishedPlatformPostId).trim() : null;
    const jobSpecs = buildCheckpointJobSpecs(publishIso, run.platform);

    const { data: rpcRows, error: rpcErr } = await supabase.rpc(
      "link_prediction_post",
      {
        p_prediction_run_id: run.id,
        p_published_post_url: rawUrl,
        p_published_platform_post_id: cleanPlatformPostId,
        p_published_at: publishIso,
        p_jobs: jobSpecs,
      }
    );

    if (rpcErr) {
      return internalError(rpcErr, { route: "prediction/link-post" });
    }

    const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!row || row.outcome === "not_found") {
      return NextResponse.json({ error: "Prediction run not found" }, { status: 404 });
    }
    if (row.outcome === "invalid_run_type") {
      return NextResponse.json(
        { error: "Only automated_post_qc prediction runs can be linked to published posts (What-If scenarios cannot be linked)." },
        { status: 400 }
      );
    }
    if (row.outcome === "conflict") {
      return NextResponse.json(
        {
          error: "Video is already linked to a published post. Admin override required to unlink.",
          isLocked: true,
          currentUrl: row.published_post_url ?? run.published_post_url ?? null,
          linkedAt: row.post_linked_at ?? run.post_linked_at ?? null,
          publishedAt: row.published_at ?? run.published_at ?? null,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      predictionRunId: row.prediction_run_id || run.id,
      jobId: row.job_id ?? run.job_id,
      publishedPostUrl: row.published_post_url || rawUrl,
      publishedPlatformPostId: row.published_platform_post_id ?? cleanPlatformPostId,
      publishedAt: row.published_at || publishIso,
      postLinkedAt: row.post_linked_at || now,
      isLinkLocked: Boolean(row.is_link_locked ?? true),
      linkGeneration: Number(row.link_generation || 1),
      jobsCreated: Number(row.jobs_created ?? jobSpecs.length),
    });
  } catch (err) {
    return internalError(err, { route: "prediction/link-post" });
  }
}
