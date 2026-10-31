import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = (searchParams.get("platform") || "all").toLowerCase();

    const supabase = getServerSupabase();

    let countQuery = supabase.from("competitor_posts").select("id", { count: "exact", head: true });
    if (platform !== "all") {
      countQuery = countQuery.eq("platform", platform);
    }
    const countRes = await countQuery;
    const totalPosts = countRes.count || 0;

    let scraperStatus = "STANDBY";
    let lastRun = totalPosts > 0 ? "Recent" : "Not run yet";

    try {
      const { data: runningRuns } = await supabase
        .from("scraper_runs")
        .select("status, started_at")
        .in("status", ["running", "queued"])
        .order("started_at", { ascending: false })
        .limit(1);

      if (runningRuns && runningRuns.length > 0) {
        scraperStatus = runningRuns[0].status === "queued" ? "QUEUED" : "RUNNING";
      }

      const { data: finishedRuns } = await supabase
        .from("scraper_runs")
        .select("finished_at")
        .not("finished_at", "is", null)
        .order("finished_at", { ascending: false })
        .limit(1);

      if (finishedRuns && finishedRuns.length > 0 && finishedRuns[0].finished_at) {
        const rawTs = String(finishedRuns[0].finished_at);
        lastRun = rawTs.replace("T", " ").slice(0, 19);
      }
    } catch (_) {}

    let dataQuery = supabase
      .from("competitor_posts")
      .select("id, platform, competitor_name, post_url, posted_at, content_type, duration_seconds, views, likes, comments, shares, caption, hashtags");

    if (platform !== "all") {
      dataQuery = dataQuery.eq("platform", platform);
    }

    const { data: rows, error: rowsErr } = await dataQuery
      .order("likes", { ascending: false })
      .limit(50);

    if (rowsErr) {
      throw new Error(`Failed to query competitor posts: ${rowsErr.message}`);
    }

    const posts = (rows || []).map((r) => {
      const dur = r.duration_seconds ? Number(r.duration_seconds) : null;
      return {
        id: r.id,
        platform: r.platform,
        competitor: r.competitor_name,
        url: r.post_url || "#",
        date: r.posted_at || "Recent",
        contentType: r.content_type || null,
        durationSeconds: dur,
        isShort: Boolean(dur && dur <= 180),
        views: r.views || 0,
        likes: r.likes || 0,
        comments: r.comments || 0,
        shares: r.shares || 0,
        caption: r.caption || "",
        hashtags: r.hashtags || "",
      };
    });

    return NextResponse.json({
      status: scraperStatus,
      lastRun,
      postsIngested: totalPosts,
      posts,
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "STANDBY",
        lastRun: "Not run yet",
        postsIngested: 0,
        posts: [],
        error: err.message,
      },
      { status: 500 }
    );
  }
}

export async function POST(request) {
  try {
    const supabase = getServerSupabase();
    const { error: runErr } = await supabase.from("scraper_runs").insert({
      platform: "all",
      run_type: "competitor_posts",
      source: "frontend_manual_trigger",
      status: "queued",
      started_at: new Date().toISOString(),
    });

    if (runErr) {
      return NextResponse.json({ error: `Failed to queue scraper: ${runErr.message}` }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Competitor scraper job queued for background worker.",
      status: "QUEUED",
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
