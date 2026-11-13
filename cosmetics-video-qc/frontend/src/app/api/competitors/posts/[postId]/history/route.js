import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * P13 — one post's metric history, read only.
 *
 * Returns the snapshots oldest first plus the post's identity, so the client can compute
 * growth with `lib/postGrowth.js`. Nothing is written and no scan is started here.
 */
export async function GET(_request, { params }) {
  try {
    const { postId } = await params;
    if (!isUuid(postId)) {
      return NextResponse.json({ error: "Invalid post id", snapshots: [] }, { status: 400 });
    }
    const supabase = getServerSupabase();

    const [{ data: post, error: postError }, historyRes] = await Promise.all([
      supabase
        .from("competitor_posts")
        .select("id,platform,competitor_name,post_url,caption,posted_at,views,likes,comments,shares,saves")
        .eq("id", postId)
        .limit(1)
        .maybeSingle(),
      supabase
        .from("post_metric_snapshots")
        .select("id,captured_at,source,views,likes,comments,shares,saves,followers_at_capture,scraper_run_id,precision,source_actor")
        .eq("post_id", postId)
        .order("captured_at", { ascending: true })
        .limit(500),
    ]);
    if (postError) throw new Error(`Failed to load the post: ${postError.message}`);
    if (!post) {
      return NextResponse.json({ error: "Post not found", snapshots: [] }, { status: 404 });
    }
    if (historyRes.error) {
      // Migration 021 may not be applied yet: say so instead of pretending there is no history.
      console.error("[competitors/posts/history] history query failed:", historyRes.error);
      return NextResponse.json(
        { error: "Post history is not available", post, snapshots: [] },
        { status: 503 },
      );
    }

    // `raw` is intentionally NOT returned: it only holds extra fields the UI never shows.
    const snapshots = historyRes.data || [];
    const latest = snapshots[snapshots.length - 1] || null;
    // P15: a rounded reading anywhere in this history means growth is approximate.
    const approx = snapshots.some((row) => String(row.precision?.views || "") === "compact_rounded");
    return NextResponse.json({
      post,
      snapshots,
      // The current counters are the newest reading; the history explains where they came from.
      latest,
      count: snapshots.length,
      approx,
      sourceActor: latest?.source_actor || null,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/posts/postId/history", extra: { snapshots: [] } });
  }
}
