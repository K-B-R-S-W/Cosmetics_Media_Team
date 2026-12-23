import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildLeaderboard } from "@/lib/leaderboard";
import { errorPct } from "@/lib/errorPct";
import { pagedRows } from "@/lib/pagedRows";
import { withLatestVersions } from "@/lib/videoVersions";
import { loadScope } from "@/lib/competitorScope";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// The card shows 5 videos. A few more rows are read because the older versions of a
// re-checked video are folded into its newest one.
const RECENT_REPORTS = 5;
const RECENT_REPORT_SCAN = 25;

export async function GET() {
  try {
    const supabase = getServerSupabase();

    const [vRes, fTotalRes, mfRes, repTotalRes, passRes] = await Promise.all([
      supabase.from("videos").select("id", { count: "exact", head: true }),
      supabase.from("findings").select("id", { count: "exact", head: true }),
      supabase
        .from("findings")
        .select("id", { count: "exact", head: true })
        .in("severity", ["MUST_FIX", "must_fix"]),
      supabase.from("reports").select("id", { count: "exact", head: true }),
      supabase
        .from("reports")
        .select("id", { count: "exact", head: true })
        .eq("verdict", "READY"),
    ]);

    // A Supabase outage resolves with { error, count: null }; without this check
    // the page would report a perfectly healthy 0/0%.
    const queryError = [vRes, fTotalRes, mfRes, repTotalRes, passRes]
      .map((result) => result?.error)
      .find(Boolean);
    if (queryError) {
      throw new Error(queryError.message || "Dashboard query failed");
    }

    const vCount = vRes.count || 0;
    const findingsTotal = fTotalRes.count || 0;
    const mustFix = mfRes.count || 0;
    const mustFixRate =
      findingsTotal > 0 ? `${((mustFix / findingsTotal) * 100).toFixed(1)}%` : "0.0%";

    const totalReports = repTotalRes.count || 0;
    const passCount = passRes.count || 0;
    const avgScore =
      totalReports > 0 ? `${Math.round((passCount / totalReports) * 100)}%` : "--";

    let reportsData = [];
    try {
      // RUN 5n / Step 2: the tile must agree with the History list and the
      // detail page, so it carries the same per-check evidence through the JSON
      // projection rather than relying on the stored verdict alone.
      const repQuery = await supabase
        .from("reports")
        .select(
          "id, job_id, video_id, verdict, status, must_fix_count, recommended_count, strategic_count, created_at, " +
          "checks:full_report_json->artifacts->checks, videos(filename, created_at)"
        )
        .order("created_at", { ascending: false })
        .limit(RECENT_REPORT_SCAN);

      reportsData = repQuery.data || [];
    } catch (_) {
      const fallbackQuery = await supabase
        .from("reports")
        .select(
          "id, job_id, video_id, verdict, status, must_fix_count, recommended_count, strategic_count, created_at, " +
          "checks:full_report_json->artifacts->checks"
        )
        .order("created_at", { ascending: false })
        .limit(RECENT_REPORT_SCAN);

      reportsData = fallbackQuery.data || [];
    }

    const latestReports = (await withLatestVersions(supabase, reportsData)).slice(0, RECENT_REPORTS);
    const recentReports = latestReports.map((r) => {
      const vInfo = r.videos || {};
      return {
        id: r.id,
        jobId: r.job_id || null,
        videoId: r.video_id,
        filename: r.original_filename || vInfo.filename || "Unknown video",
        version: r.version || 1,
        verdict: (r.verdict || "").toUpperCase(),
        // RUN 5n / Step 2: the same inputs the shared derivation needs, so the
        // tile can show the one agreed label.
        checks: r.checks && typeof r.checks === "object" ? r.checks : null,
        status: String(r.status || "").toLowerCase() || null,
        mustFix: r.must_fix_count || 0,
        recommended: r.recommended_count || 0,
        date: vInfo.created_at || r.created_at,
      };
    });

    // P13: the talent board ranks ACCOUNTS (there is no face-recognition provider),
    // so it is built from the public post counters plus the follower snapshots.
    // raw_json is never selected.
    let leaderboard = { rows: [], total: 0, accounts: 0, metric: "followers" };
    let presenters = [];
    let asOf = null;
    try {
      const [postsData, { data: competitorsData }, compScope, profileData] = await Promise.all([
        pagedRows(() => supabase
          .from("competitor_posts")
          .select("id,competitor_name,platform,post_url,caption,posted_at,post_date,views,likes,comments,shares,saves")
          .order("posted_at", { ascending: false })
          .order("id", { ascending: false })),
        supabase.from("competitors").select("id,name,is_own,is_active"),
        loadScope(supabase).catch(() => null),
        pagedRows(() => supabase
          .from("competitor_profile_snapshots")
          .select("competitor_id,platform,captured_at,followers")
          .order("captured_at", { ascending: false })
          .order("id", { ascending: false })),
      ]);
      const built = buildLeaderboard(postsData || [], competitorsData || [], profileData || [], { metric: "followers", scope: compScope });
      leaderboard = { ...built, rows: built.rows };
      presenters = built.rows.slice(0, 5).map((row) => ({ name: row.account, count: row.reels }));
      asOf = (profileData || [])
        .map((row) => row.captured_at)
        .filter(Boolean)
        .sort()
        .pop() || (postsData || [])
        .map((row) => row.posted_at)
        .filter(Boolean)
        .sort()
        .pop() || null;
    } catch (_) {}

    let calibrationMape = "--";
    // How many different videos the forecast error is measured on. One video can have
    // several checkpoints and platforms, so this is not the number of readings.
    let actualsCount = 0;
    try {
      const { data: actData } = await supabase
        .from("prediction_actuals")
        .select("actual_views, link_generation, status, prediction_runs(id, video_id, p50_views, link_generation, is_test)")
        .limit(200);

      if (actData && actData.length > 0) {
        let sumApe = 0;
        let count = 0;
        const measuredVideos = new Set();
        for (const item of actData) {
          const pr = item.prediction_runs;
          if (!pr || pr.is_test) continue;
          if (item.status !== "on_time") continue;
          if (Number(item.link_generation ?? 0) !== Number(pr.link_generation ?? 0)) continue;
          const actual = Number(item.actual_views || 0);
          const predicted = Number(pr.p50_views || 0);
          if (actual > 0 && predicted > 0) {
            sumApe += errorPct(actual, predicted);
            count += 1;
            measuredVideos.add(pr.video_id || pr.id);
          }
        }
        if (count > 0) {
          calibrationMape = `${(sumApe / count).toFixed(1)}%`;
          actualsCount = measuredVideos.size;
        }
      }
    } catch (_) {}

    // Progress toward the first accuracy number, so the empty state can say where
    // things stand instead of only "awaiting". Best effort: a missing table or
    // column just leaves the counts at 0 and never breaks the dashboard.
    let linkedCount = 0;
    let checkpointCount = 0;
    try {
      const [linkedRes, actualsRes] = await Promise.all([
        supabase
          .from("prediction_runs")
          .select("id", { count: "exact", head: true })
          .not("published_post_url", "is", null)
          .neq("is_test", true),
        supabase.from("prediction_actuals").select("id", { count: "exact", head: true }),
      ]);
      if (!linkedRes?.error) linkedCount = linkedRes?.count || 0;
      if (!actualsRes?.error) checkpointCount = actualsRes?.count || 0;
    } catch (_) {}

    return NextResponse.json({
      videosAnalyzed: vCount,
      mustFixRate,
      avgQcScore: avgScore,
      calibrationMape,
      actualsCount,
      linkedCount,
      checkpointCount,
      presenters,
      leaderboard,
      asOf,
      recentReports,
    });
  } catch (err) {
    const requestId = crypto.randomUUID();
    console.error(`[dashboard] internal error (request ${requestId}):`, err);
    return NextResponse.json(
      {
        videosAnalyzed: 0,
        mustFixRate: "0.0%",
        avgQcScore: "--",
        calibrationMape: "--",
        actualsCount: 0,
        presenters: [],
        leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
        asOf: null,
        recentReports: [],
        error: "Internal server error",
        requestId,
      },
      { status: 503 }
    );
  }
}
