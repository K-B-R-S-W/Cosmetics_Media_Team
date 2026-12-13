import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const CHECKPOINT_KEYS = ["24h", "72h", "7d", "30d"];
const TRACKED_PLATFORMS = new Set(["tiktok", "instagram", "facebook", "youtube"]);

export function classifyRangePosition(actualViews, p25, p75) {
  const actual = Number(actualViews);
  const low = Number(p25);
  const high = Number(p75);
  if (!Number.isFinite(actual) || actual <= 0 || !Number.isFinite(low) || !Number.isFinite(high)) {
    return null;
  }
  if (actual < low) return "below";
  if (actual > high) return "above";
  return "within range";
}

export function buildLinkedPostRows(runs = [], actuals = [], reportsByJob = new Map()) {
  const actualsByRun = new Map();
  for (const row of actuals || []) {
    const runId = row.prediction_run_id;
    if (!runId) continue;
    if (!actualsByRun.has(runId)) actualsByRun.set(runId, []);
    actualsByRun.get(runId).push(row);
  }

  const items = [];
  for (const run of runs || []) {
    if (!run || run.is_test) continue;
    if (!run.published_post_url) continue;
    const platform = String(run.platform || "").trim().toLowerCase();
    const autoTracked = TRACKED_PLATFORMS.has(platform);
    const runGen = Number(run.link_generation ?? 0);
    const runActuals = (actualsByRun.get(run.id) || []).filter(
      (a) => Number(a.link_generation ?? 0) === runGen,
    );

    const checkpoints = {};
    const points = [];
    for (const key of CHECKPOINT_KEYS) {
      const match = runActuals.find((a) => a.checkpoint === key) || null;
      if (match) {
        const views = match.actual_views != null ? Number(match.actual_views) : null;
        checkpoints[key] = {
          views,
          likes: match.actual_likes != null ? Number(match.actual_likes) : null,
          comments: match.actual_comments != null ? Number(match.actual_comments) : null,
          shares: match.actual_shares != null ? Number(match.actual_shares) : null,
          saves: match.actual_saves != null ? Number(match.actual_saves) : null,
          status: match.status || null,
          observedAt: match.observed_at || match.recorded_at || null,
          rangePosition: classifyRangePosition(views, run.p25_views, run.p75_views),
        };
        points.push({
          checkpoint: key,
          captured_at: match.observed_at || match.recorded_at || null,
          source: match.status || "checkpoint",
          views,
          likes: match.actual_likes != null ? Number(match.actual_likes) : null,
          comments: match.actual_comments != null ? Number(match.actual_comments) : null,
          shares: match.actual_shares != null ? Number(match.actual_shares) : null,
          saves: match.actual_saves != null ? Number(match.actual_saves) : null,
        });
      } else {
        checkpoints[key] = null;
      }
    }

    const reportMeta = run.job_id ? reportsByJob.get(run.job_id) : null;
    items.push({
      id: run.id,
      jobId: run.job_id || null,
      platform,
      autoTracked,
      publishedPostUrl: run.published_post_url,
      postLinkedAt: run.post_linked_at || null,
      createdAt: reportMeta?.createdAt || run.created_at || null,
      filename: reportMeta?.filename || "Saved report",
      p25: run.p25_views != null ? Number(run.p25_views) : null,
      p50: run.p50_views != null ? Number(run.p50_views) : null,
      p75: run.p75_views != null ? Number(run.p75_views) : null,
      checkpoints,
      points,
    });
  }
  return items;
}

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const { data: runs, error: runsError } = await supabase
      .from("prediction_runs")
      .select("id, job_id, platform, p25_views, p50_views, p75_views, published_post_url, post_linked_at, created_at, link_generation, is_test")
      .not("published_post_url", "is", null)
      .eq("is_test", false)
      .order("post_linked_at", { ascending: false })
      .limit(50);

    if (runsError) {
      throw new Error(runsError.message || "Failed to load linked prediction runs");
    }

    const validRuns = runs || [];
    if (validRuns.length === 0) {
      return NextResponse.json({ posts: [], total: 0 });
    }

    const runIds = validRuns.map((r) => r.id).filter(Boolean);
    const jobIds = [...new Set(validRuns.map((r) => r.job_id).filter(Boolean))];

    const [actualsRes, reportsRes] = await Promise.all([
      supabase
        .from("prediction_actuals")
        .select("prediction_run_id, link_generation, checkpoint, status, observed_at, recorded_at, actual_views, actual_likes, actual_comments, actual_shares, actual_saves")
        .in("prediction_run_id", runIds),
      jobIds.length > 0
        ? supabase
            .from("reports")
            .select("job_id, created_at, videos(filename)")
            .in("job_id", jobIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (actualsRes.error) {
      throw new Error(actualsRes.error.message || "Failed to load prediction actuals");
    }

    const reportsByJob = new Map();
    for (const rep of reportsRes.data || []) {
      if (rep.job_id && !reportsByJob.has(rep.job_id)) {
        reportsByJob.set(rep.job_id, {
          filename: rep.videos?.filename || "Saved report",
          createdAt: rep.created_at || null,
        });
      }
    }

    const posts = buildLinkedPostRows(validRuns, actualsRes.data || [], reportsByJob);
    return NextResponse.json({ posts, total: posts.length });
  } catch (error) {
    return internalError(error, { route: "dashboard/linked-posts", extra: { posts: [], total: 0 } });
  }
}
