import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { errorPct as computeErrorPct, withinPredictedRange as isWithinPredictedRange } from "@/lib/errorPct";
import { resolvePredictionRun } from "@/lib/predictionRunLookup";

export const dynamic = "force-dynamic";

const CHECKPOINT_HOURS = {
  "24h": 24,
  "72h": 72,
  "7d": 168,
  "30d": 720,
};

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const predictionRunId = searchParams.get("predictionRunId");
    const jobId = searchParams.get("jobId");
    const platform = searchParams.get("platform");

    const supabase = getServerSupabase();

    let targetRunId = predictionRunId;
    let run = null;

    if (predictionRunId || jobId) {
      const { data: r, error: resolveErr } = await resolvePredictionRun(supabase, {
        predictionRunId,
        jobId,
        platform,
      });
      if (resolveErr?.code === "AMBIGUOUS_PREDICTION_RUN") {
        return NextResponse.json(
          { error: "Multiple platform prediction runs exist for this job; specify predictionRunId or platform." },
          { status: 400 },
        );
      }
      run = r;
      if (!targetRunId && r) {
        targetRunId = r.id;
      }
    }

    if (!targetRunId) {
      return NextResponse.json(
        { error: "predictionRunId or jobId is required" },
        { status: 400 }
      );
    }

    const currentGeneration = Number(run?.link_generation ?? 0);

    let actualsQuery = supabase
      .from("prediction_actuals")
      .select("*")
      .eq("prediction_run_id", targetRunId);
    if (run) {
      actualsQuery = actualsQuery.eq("link_generation", currentGeneration);
    }
    const { data: actuals, error: actErr } = await actualsQuery.order("recorded_at", { ascending: true });

    if (actErr) {
      return internalError(actErr, { route: "prediction/checkpoints" });
    }

    let checkpointJobs = [];
    if (run) {
      try {
        const { data: jobsData } = await supabase
          .from("prediction_checkpoint_jobs")
          .select("checkpoint, status, attempts, due_at, next_attempt_at, last_error_code, link_generation")
          .eq("prediction_run_id", targetRunId)
          .eq("link_generation", currentGeneration);
        checkpointJobs = jobsData || [];
      } catch (_) {
        checkpointJobs = [];
      }
    }
    const jobsByCheckpoint = new Map(checkpointJobs.map((j) => [j.checkpoint, j]));

    const predictedP50 = Number(run?.p50_views ?? 0);
    const predictedP25 = Number(run?.p25_views ?? 0);
    const predictedP75 = Number(run?.p75_views ?? 0);

    const enrichedCheckpoints = (actuals || []).map((cp) => {
      const actualViews = Number(cp.actual_views || 0);
      const diff = actualViews - predictedP50;
      // W6: the same error_pct rule the backend stores, so the two never disagree.
      const errorPct = computeErrorPct(actualViews, predictedP50);
      const withinRange = isWithinPredictedRange(actualViews, predictedP25, predictedP75);

      return {
        id: cp.id,
        checkpoint: cp.checkpoint,
        recordedAt: cp.recorded_at,
        loggedAt: cp.recorded_at,
        actualViews,
        actualLikes: Number(cp.actual_likes || 0),
        actualComments: Number(cp.actual_comments || 0),
        actualShares: Number(cp.actual_shares || 0),
        predictedP50,
        predictedP25,
        predictedP75,
        diffViews: diff,
        errorPct,
        withinRange,
        status: cp.status || "legacy_unverified",
        linkGeneration: Number(cp.link_generation ?? 0),
      };
    });

    const standardCheckpoints = ["24h", "72h", "7d", "30d"];
    const statusGrid = standardCheckpoints.map((cpName) => {
      const logged = enrichedCheckpoints.find((c) => c.checkpoint === cpName);
      const job = jobsByCheckpoint.get(cpName) || null;
      let dueAt = job?.due_at || null;
      const pubAnchor = run?.published_at || run?.post_linked_at;
      if (!dueAt && pubAnchor) {
        const linkTime = new Date(pubAnchor).getTime();
        const hrs = CHECKPOINT_HOURS[cpName] || 24;
        dueAt = new Date(linkTime + hrs * 3600 * 1000).toISOString();
      }

      return {
        checkpoint: cpName,
        isLogged: Boolean(logged),
        dueAt,
        jobStatus: job?.status || null,
        actualStatus: logged?.status || null,
        attempts: job ? Number(job.attempts || 0) : 0,
        errorCode: job?.last_error_code || null,
        nextAttemptAt: job?.next_attempt_at || null,
        data: logged || null,
      };
    });

    return NextResponse.json({
      success: true,
      predictionRunId: targetRunId,
      publishedPostUrl: run?.published_post_url || null,
      publishedAt: run?.published_at || null,
      postLinkedAt: run?.post_linked_at || null,
      isLinkLocked: Boolean(run?.is_link_locked),
      predictedP50,
      predictedP25,
      predictedP75,
      checkpoints: enrichedCheckpoints,
      statusGrid,
    });
  } catch (err) {
    return internalError(err, { route: "prediction/checkpoints" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { predictionRunId = null, jobId = null } = body;
    const supabase = getServerSupabase();

    let query = supabase
      .from("prediction_runs")
      .select("id, platform, published_post_url, published_at, post_linked_at, p25_views, p50_views, p75_views, run_type, is_link_locked, link_generation, is_test")
      .eq("run_type", "automated_post_qc")
      .eq("is_test", false)
      .not("published_post_url", "is", null);

    if (predictionRunId) {
      query = query.eq("id", predictionRunId);
    } else if (jobId) {
      query = query.eq("job_id", jobId);
    }

    const { data: runs, error: runsErr } = await query;
    if (runsErr) {
      return internalError(runsErr, { route: "prediction/checkpoints" });
    }

    const evaluatedRuns = [];
    const now = Date.now();

    for (const r of runs || []) {
      if (r.is_test) continue;
      const pubTime = r.published_at || r.post_linked_at;
      if (!pubTime || !r.published_post_url) continue;

      const ageHours = (now - new Date(pubTime).getTime()) / (3600 * 1000);

      const { data: existingActuals } = await supabase
        .from("prediction_actuals")
        .select("checkpoint")
        .eq("prediction_run_id", r.id)
        .eq("link_generation", Number(r.link_generation ?? 0));

      const existingCps = new Set((existingActuals || []).map((x) => x.checkpoint));
      const dueCheckpoints = Object.entries(CHECKPOINT_HOURS)
        .filter(([cp, threshold]) => ageHours >= threshold && !existingCps.has(cp))
        .map(([cp]) => cp);

      evaluatedRuns.push({
        predictionRunId: r.id,
        publishedPostUrl: r.published_post_url,
        ageHours: Math.round(ageHours * 10) / 10,
        dueCheckpoints,
      });
    }

    return NextResponse.json({
      success: true,
      evaluatedRunsCount: evaluatedRuns.length,
      evaluatedRuns,
    });
  } catch (err) {
    return internalError(err, { route: "prediction/checkpoints" });
  }
}
