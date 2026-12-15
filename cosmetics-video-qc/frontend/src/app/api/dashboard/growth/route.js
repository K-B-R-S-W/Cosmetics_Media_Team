import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { snapshotAtCheckpoint, topMovers } from "@/lib/postGrowth";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";
import { SECTION_SOCIAL, loadScope } from "@/lib/competitorScope";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const WINDOWS = [7, 30];
const METRICS = ["views", "likes", "comments", "shares", "saves"];
const MAX_POSTS = 300;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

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
    const requestedLimit = Number.parseInt(searchParams.get("limit") || "", 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(MAX_LIMIT, Math.max(1, requestedLimit)) : DEFAULT_LIMIT;
    const trackedOnly = searchParams.get("tracked") === "1";
    const showHidden = searchParams.get("hidden") === "1";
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
    const growthScope = await loadScope(supabase).catch(() => null);
    const brandShown = (name) => !growthScope || !growthScope.isHidden(name, SECTION_SOCIAL);
    for (const row of (data || []).filter((entry) => brandShown(entry.competitor_name))) {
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
    // Best effort: a missing watchlist or hidden table must never break the card.
    const idSet = async (table) => {
      try {
        const { data: rows, error: tableError } = await supabase.from(table).select("post_id").limit(2000);
        if (tableError) return new Set();
        return new Set((rows || []).map((row) => String(row.post_id)));
      } catch (_) {
        return new Set();
      }
    };
    const [watchedIds, hiddenIds] = await Promise.all([idSet("post_watchlist"), idSet("post_growth_hidden")]);

    const withHistory = [...byPost.values()].filter((post) => post.snapshots.length >= 2);
    const hiddenCount = withHistory.filter((post) => hiddenIds.has(post.postId)).length;
    const visible = withHistory.filter((post) => (showHidden ? hiddenIds.has(post.postId) : !hiddenIds.has(post.postId)));
    // The watchlist can hold posts that do not have a second reading yet (just added, or not
    // refreshed since). They cannot show growth, so they are listed separately as "waiting".
    const withHistoryIds = new Set(withHistory.map((post) => post.postId));
    const waitingIds = [...watchedIds].filter((id) => !withHistoryIds.has(id) && !hiddenIds.has(id));
    let awaitingTracked = [];
    if (waitingIds.length > 0) {
      try {
        const { data: waitingPosts } = await supabase
          .from("competitor_posts")
          .select("id,competitor_name,platform,caption,thumbnail_url,post_url")
          .in("id", waitingIds.slice(0, 50));
        awaitingTracked = (waitingPosts || []).filter((post) => brandShown(post.competitor_name)).map((post) => ({
          postId: String(post.id),
          competitor: post.competitor_name,
          platform: post.platform,
          caption: post.caption || null,
          postUrl: post.post_url || null,
          liveThumbnailUrl: post.thumbnail_url && /^https?:/i.test(post.thumbnail_url) ? post.thumbnail_url : null,
        }));
      } catch (_) {
        awaitingTracked = [];
      }
    }
    // Every watchlist post counts as tracked, with or without a second reading.
    const watchedCount = watchedIds.size - [...watchedIds].filter((id) => hiddenIds.has(id)).length;
    const scoped = trackedOnly ? visible.filter((post) => watchedIds.has(post.postId)) : visible;
    const posts = scoped.slice(0, MAX_POSTS);

    const snapshotsByPost = new Map(posts.map((post) => [post.postId, post.snapshots]));
    const percentOrNull = (mover) => mover.percent;
    const windows = Object.fromEntries(
      WINDOWS.map((days) => [
        String(days),
        topMovers(posts, { metric, windowDays: days }).slice(0, limit).map((mover) => {
          const history = snapshotsByPost.get(mover.postId) || [];
          return {
            ...mover,
            watched: watchedIds.has(String(mover.postId)),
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
      // The real total before the 300-post cap, so the card never says "300" for 1,200.
      totalWithHistory: scoped.length,
      watchedCount,
      awaitingTracked: showHidden ? [] : awaitingTracked,
      hiddenCount,
      limit,
      capped: scoped.length > MAX_POSTS,
      measuredSince: since,
      // Nothing runs here; the numbers exist only after scans/refreshes.
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    return internalError(error, { route: "dashboard/growth", extra: { windows: {} } });
  }
}
