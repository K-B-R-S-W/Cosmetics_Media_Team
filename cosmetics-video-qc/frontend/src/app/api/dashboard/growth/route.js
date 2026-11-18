import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { snapshotAtCheckpoint, topMovers } from "@/lib/postGrowth";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";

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
      .select("post_id,platform,competitor_name,captured_at,views,likes,comments,shares,saves,competitor_posts!inner(thumbnail_url,preview_cache_key,post_url,caption)")
      .gte("captured_at", since)
      .order("captured_at", { ascending: true })
      .limit(5000);
    if (error) {
      // Migration 021 may not be applied yet.
      console.error("[dashboard/growth] history query failed:", error);
      return NextResponse.json(
        { error: "Growth history is not available", windows: {} },
        { status: 503 },
      );
    }

    // Small thumbnails for the rows: presigned cache objects, one presign per key.
    const previewCache = new Map();
    const thumbnailFor = async (key) => {
      if (!key || !isStorageConfigured()) return null;
      if (!previewCache.has(key)) {
        try {
          previewCache.set(key, await presignGet(key));
        } catch (_) {
          previewCache.set(key, null);
        }
      }
      return previewCache.get(key);
    };

    const byPost = new Map();
    for (const row of data || []) {
      const key = String(row.post_id);
      const post = row.competitor_posts || {};
      if (!byPost.has(key)) {
        // P-IMG: the presigned cached copy is the durable one; a Meta/TikTok CDN URL
        // carries an expiry (the ``oe=`` parameter) and must only be the fallback.
        const liveThumbnailUrl = (post.thumbnail_url && /^https?:/i.test(post.thumbnail_url))
          ? post.thumbnail_url
          : null;
        const cachedThumbnailUrl = await thumbnailFor(post.preview_cache_key);
        byPost.set(key, {
          postId: key,
          competitor: row.competitor_name,
          platform: row.platform,
          postUrl: post.post_url || null,
          caption: post.caption || null,
          // Kept for existing clients: the best URL, cached first.
          thumbnailUrl: cachedThumbnailUrl || liveThumbnailUrl,
          cachedThumbnailUrl,
          liveThumbnailUrl,
          snapshots: [],
        });
      }
      byPost.get(key).snapshots.push(row);
    }
    const posts = [...byPost.values()].filter((post) => post.snapshots.length >= 2).slice(0, MAX_POSTS);

    const snapshotsByPost = new Map(posts.map((post) => [post.postId, post.snapshots]));
    const percentOrNull = (mover) => mover.percent;
    const windows = Object.fromEntries(
      WINDOWS.map((days) => [
        String(days),
        topMovers(posts, { metric, windowDays: days }).slice(0, 10).map((mover) => {
          const history = snapshotsByPost.get(mover.postId) || [];
          return {
            ...mover,
            // The four checkpoint chips: the value measured at 24h/72h/7d/30d, or null.
            checkpoints: Object.fromEntries(
              ["24h", "72h", "7d", "30d"].map((key) => {
                const point = snapshotAtCheckpoint(history, key, metric);
                return [key, point.status === "captured" ? point.value : null];
              }),
            ),
            percent: percentOrNull(mover),
          };
        }),
      ]),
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
    return internalError(error, { route: "dashboard/growth", extra: { windows: {} } });
  }
}
