import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { topMovers } from "@/lib/postGrowth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const WINDOWS = [7, 30];
const METRICS = ["views", "likes", "comments", "shares", "saves"];
const MAX_POSTS = 300;

/**
 * P13 — top movers over the last 7 and 30 days, read only.
 *
 * Only posts with at least two snapshots can move, so the query starts from the newest
 * snapshots and groups them per post in memory. A count the platform never reported stays
 * null (never 0), and `lib/postGrowth.js` does the maths so the same rule as the UI applies.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const metric = METRICS.includes((searchParams.get("metric") || "").toLowerCase())
      ? (searchParams.get("metric") || "").toLowerCase()
      : "likes";
    const supabase = getServerSupabase();

    const since = new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString();
    const { data, error } = await supabase
      .from("post_metric_snapshots")
      .select("post_id,platform,competitor_name,captured_at,views,likes,comments,shares,saves")
      .gte("captured_at", since)
      .order("captured_at", { ascending: true })
      .limit(5000);
    if (error) {
      // Migration 021 may not be applied yet.
      return NextResponse.json(
        { error: `Growth history is not available: ${error.message}`, windows: {} },
        { status: 503 },
      );
    }

    const byPost = new Map();
    for (const row of data || []) {
      const key = String(row.post_id);
      if (!byPost.has(key)) {
        byPost.set(key, {
          postId: key,
          competitor: row.competitor_name,
          platform: row.platform,
          snapshots: [],
        });
      }
      byPost.get(key).snapshots.push(row);
    }
    const posts = [...byPost.values()].filter((post) => post.snapshots.length >= 2).slice(0, MAX_POSTS);

    const windows = Object.fromEntries(
      WINDOWS.map((days) => [String(days), topMovers(posts, { metric, windowDays: days }).slice(0, 10)]),
    );
    return NextResponse.json({
      metric,
      windows,
      postsWithHistory: posts.length,
      measuredSince: since,
      // Nothing runs here; the numbers exist only after scans/refreshes.
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json({ error: error.message, windows: {} }, { status: 500 });
  }
}
