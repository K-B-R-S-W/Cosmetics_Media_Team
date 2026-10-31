import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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
      const repQuery = await supabase
        .from("reports")
        .select(
          "id, video_id, verdict, must_fix_count, recommended_count, strategic_count, created_at, videos(filename, created_at)"
        )
        .order("created_at", { ascending: false })
        .limit(5);

      reportsData = repQuery.data || [];
    } catch (_) {
      const fallbackQuery = await supabase
        .from("reports")
        .select(
          "id, video_id, verdict, must_fix_count, recommended_count, strategic_count, created_at"
        )
        .order("created_at", { ascending: false })
        .limit(5);

      reportsData = fallbackQuery.data || [];
    }

    const recentReports = reportsData.map((r) => {
      const vInfo = r.videos || {};
      return {
        id: r.id,
        videoId: r.video_id,
        filename: vInfo.filename || "Unknown video",
        verdict: (r.verdict || "").toUpperCase(),
        mustFix: r.must_fix_count || 0,
        recommended: r.recommended_count || 0,
        date: vInfo.created_at || r.created_at,
      };
    });

    let presenters = [];
    try {
      const { data: postsData } = await supabase
        .from("competitor_posts")
        .select("competitor_name");

      if (postsData && postsData.length > 0) {
        const counts = {};
        for (const p of postsData) {
          const name = p.competitor_name;
          if (name) {
            counts[name] = (counts[name] || 0) + 1;
          }
        }
        presenters = Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([name, count]) => ({ name, count }));
      }
    } catch (_) {}

    let calibrationMape = "--";
    try {
      const { data: actData } = await supabase
        .from("prediction_actuals")
        .select("actual_views, prediction_runs(p50_views)")
        .limit(200);

      if (actData && actData.length > 0) {
        let sumApe = 0;
        let count = 0;
        for (const item of actData) {
          const actual = Number(item.actual_views || 0);
          const predicted = Number(item.prediction_runs?.p50_views || 0);
          if (actual > 0 && predicted > 0) {
            sumApe += (Math.abs(actual - predicted) / actual) * 100.0;
            count += 1;
          }
        }
        if (count > 0) {
          calibrationMape = `${(sumApe / count).toFixed(1)}%`;
        }
      }
    } catch (_) {}

    return NextResponse.json({
      videosAnalyzed: vCount,
      mustFixRate,
      avgQcScore: avgScore,
      calibrationMape,
      presenters,
      recentReports,
    });
  } catch (err) {
    return NextResponse.json(
      {
        videosAnalyzed: 0,
        mustFixRate: "0.0%",
        avgQcScore: "--",
        calibrationMape: "--",
        presenters: [],
        recentReports: [],
        error: err.message,
      },
      { status: 200 }
    );
  }
}
