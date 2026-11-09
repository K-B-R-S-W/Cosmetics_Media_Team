import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { launchBackend } from "@/lib/backendLauncher";
import { readBackendEnv } from "@/lib/backendEnv";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";
import { buildBrandAlias, brandForName, knownCount, scheduleText } from "@/lib/competitorPosts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const PLATFORMS = ["instagram", "tiktok", "youtube", "facebook"];
const ORGANIC_RUN_TYPES = ["competitor", "competitor_posts"];

/** The schedule the scheduler really reads (backend/.env, then process env, then defaults). */
function realSchedule() {
  const env = readBackendEnv(["COMPETITOR_SCHEDULE_WEEKDAY", "COMPETITOR_SCHEDULE_HOUR"]);
  const weekday = env.COMPETITOR_SCHEDULE_WEEKDAY || "sunday";
  const rawHour = env.COMPETITOR_SCHEDULE_HOUR;
  const hour = rawHour === undefined || rawHour === "" ? 3 : Number(rawHour);
  return {
    weekday,
    hour: Number.isInteger(hour) ? hour : 3,
    text: scheduleText(weekday, hour),
  };
}

/** P7: the YouTube tab must say which of the two inputs is missing. */
function youtubeInputs() {
  const env = readBackendEnv([
    "APIFY_API_TOKEN_YOUTUBE_1",
    "APIFY_API_TOKEN_YOUTUBE_2",
    "APIFY_API_TOKEN_YOUTUBE",
    "YOUTUBE_API_KEY",
  ]);
  return {
    token: Boolean(
      env.APIFY_API_TOKEN_YOUTUBE_1
      || env.APIFY_API_TOKEN_YOUTUBE_2
      || env.APIFY_API_TOKEN_YOUTUBE,
    ),
    dataApiKey: Boolean(env.YOUTUBE_API_KEY),
  };
}

async function postsByPlatform(supabase) {
  const entries = await Promise.all(
    PLATFORMS.map(async (platform) => {
      const { count } = await supabase
        .from("competitor_posts")
        .select("id", { count: "exact", head: true })
        .eq("platform", platform);
      return [platform, count || 0];
    }),
  );
  return Object.fromEntries(entries);
}

async function configuredPlatformRows(supabase) {
  const counts = Object.fromEntries(PLATFORMS.map((platform) => [platform, 0]));
  const { data } = await supabase.from("competitors").select("platform");
  for (const row of data || []) {
    const platform = String(row?.platform || "").toLowerCase();
    if (platform in counts) counts[platform] += 1;
  }
  return counts;
}

function scanResultsOf(row) {
  const details = row?.details;
  if (!details) return [];
  let parsed = details;
  if (typeof details === "string") {
    try {
      parsed = JSON.parse(details);
    } catch (_) {
      return [];
    }
  }
  const results = parsed?.per_target;
  return Array.isArray(results) ? results : [];
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = (searchParams.get("platform") || "all").toLowerCase();

    const supabase = getServerSupabase();

    let countQuery = supabase.from("competitor_posts").select("id", { count: "exact", head: true });
    if (platform !== "all") {
      countQuery = countQuery.eq("platform", platform);
    }

    const [countRes, platformCounts, platformRows, competitorRows] = await Promise.all([
      countQuery,
      postsByPlatform(supabase),
      configuredPlatformRows(supabase),
      supabase.from("competitors").select("name,platform,handle,profile_url"),
    ]);
    const totalPosts = countRes.count || 0;

    let scraperStatus = "STANDBY";
    let lastSync = null;
    let scanRow = null;
    try {
      const [{ data: runningRuns }, { data: finishedRuns }, { data: scanRows }] = await Promise.all([
        supabase
          .from("scraper_runs")
          .select("status, started_at")
          .in("status", ["running", "queued"])
          .order("started_at", { ascending: false })
          .limit(1),
        supabase
          .from("scraper_runs")
          .select("finished_at")
          .in("run_type", ORGANIC_RUN_TYPES)
          // P6: a partial run that stored posts is still a real sync; only a total
          // error leaves the last-sync time unchanged.
          .in("status", ["success", "partial"])
          .not("finished_at", "is", null)
          .order("finished_at", { ascending: false })
          .limit(1),
        supabase
          .from("scraper_runs")
          .select("id,status,started_at,finished_at,error_msg,details,run_type,source")
          .eq("platform", "all")
          .in("run_type", ORGANIC_RUN_TYPES)
          .order("started_at", { ascending: false })
          .limit(1),
      ]);

      if (runningRuns && runningRuns.length > 0) {
        scraperStatus = runningRuns[0].status === "queued" ? "QUEUED" : "RUNNING";
      }
      if (finishedRuns && finishedRuns.length > 0) {
        lastSync = finishedRuns[0].finished_at || null;
      }
      scanRow = (scanRows || [])[0] || null;
    } catch (_) {}

    let dataQuery = supabase
      .from("competitor_posts")
      .select("id, platform, competitor_name, post_url, posted_at, post_date, content_type, product_category, media_type, thumbnail_url, media_urls, preview_cache_key, preview_cache_url, duration_seconds, views, likes, comments, shares, saves, caption, hashtags");

    if (platform !== "all") {
      dataQuery = dataQuery.eq("platform", platform);
    }

    const { data: rows, error: rowsErr } = await dataQuery
      .order("likes", { ascending: false, nullsFirst: false })
      .limit(50);

    if (rowsErr) {
      throw new Error(`Failed to query competitor posts: ${rowsErr.message}`);
    }

    const alias = buildBrandAlias(competitorRows.data || []);
    const presignCache = new Map();
    const presignPostPreview = async (key) => {
      if (!key || !isStorageConfigured()) return null;
      if (presignCache.has(key)) return presignCache.get(key);
      try {
        const url = await presignGet(key);
        presignCache.set(key, url);
        return url;
      } catch (_) {
        return null;
      }
    };
    const previewKeys = [...new Set((rows || []).map((row) => row.preview_cache_key).filter(Boolean))];
    const previewUrls = new Map(await Promise.all(
      previewKeys.map(async (key) => [key, await presignPostPreview(key)]),
    ));
    const posts = (rows || []).map((r) => {
      const dur = r.duration_seconds ? Number(r.duration_seconds) : null;
      const mediaType = r.media_type || null;
      const isShort = mediaType === "short"
        || (["reel", "video", "stream"].includes(mediaType) && Boolean(dur && dur <= 180));
      return {
        id: r.id,
        platform: r.platform,
        // P6 STEP 1a: old rows stored under a handle/URL group under the brand name.
        competitor: brandForName(r.competitor_name, alias),
        url: r.post_url || "#",
        date: r.posted_at || r.post_date || null,
        contentType: r.content_type || null,
        productCategory: r.product_category || null,
        mediaType,
        thumbnailUrl: r.thumbnail_url || null,
        mediaUrls: Array.isArray(r.media_urls) ? r.media_urls : [],
        previewCacheUrl: r.preview_cache_key
          ? (previewUrls.get(r.preview_cache_key) || r.preview_cache_url || null)
          : (r.preview_cache_url || null),
        durationSeconds: dur,
        isShort,
        views: knownCount(r.views),
        likes: knownCount(r.likes),
        comments: knownCount(r.comments),
        shares: knownCount(r.shares),
        saves: knownCount(r.saves),
        caption: r.caption || "",
        hashtags: r.hashtags ?? [],
      };
    });

    return NextResponse.json({
      status: scraperStatus,
      lastRun: lastSync || "Not run yet",
      lastSync,
      postsIngested: totalPosts,
      platformCounts,
      platformRows,
      youtube: { rows: platformRows.youtube || 0, ...youtubeInputs() },
      schedule: realSchedule(),
      scan: {
        runId: scanRow?.id || null,
        status: scanRow?.status || null,
        startedAt: scanRow?.started_at || null,
        finishedAt: scanRow?.finished_at || null,
        error: scanRow?.error_msg || null,
        results: scanResultsOf(scanRow),
      },
      posts,
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "STANDBY",
        lastRun: "Not run yet",
        lastSync: null,
        postsIngested: 0,
        platformCounts: Object.fromEntries(PLATFORMS.map((platform) => [platform, 0])),
        platformRows: Object.fromEntries(PLATFORMS.map((platform) => [platform, 0])),
        youtube: { rows: 0, ...youtubeInputs() },
        schedule: realSchedule(),
        scan: { runId: null, status: null, results: [] },
        posts: [],
        error: err.message,
      },
      { status: 500 },
    );
  }
}

export async function POST(_request) {
  try {
    const supabase = getServerSupabase();
    const runId = crypto.randomUUID();
    const { error: runErr } = await supabase.from("scraper_runs").insert({
      id: runId,
      platform: "all",
      run_type: "competitor_posts",
      source: "frontend_manual_trigger",
      status: "queued",
      started_at: new Date().toISOString(),
    });

    if (runErr) {
      return NextResponse.json({ error: `Failed to queue scraper: ${runErr.message}` }, { status: 500 });
    }

    // P6 STEP 1c: start the scan the same way the ad check starts, instead of leaving
    // the row for a worker that may not be running. The claim is atomic, so if a worker
    // already took the row this process exits without doing anything.
    const launched = launchBackend("competitors.ingest_competitor", ["--run-id", runId]);

    return NextResponse.json({
      success: true,
      runId,
      message: "Competitor scan queued.",
      status: "QUEUED",
      ...launched,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
