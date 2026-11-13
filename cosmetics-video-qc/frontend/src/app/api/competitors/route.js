import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { launchBackend } from "@/lib/backendLauncher";
import { onDemandWakeProvider, onDemandWorkerActive } from "@/lib/onDemandWorker";
import { normalizeScrapeDays } from "@/lib/scrapeWindow";
import { wakeIfStaleQueue } from "@/lib/staleQueueWake";
import { createSupabaseWakeAttemptStore } from "@/lib/wakeAttemptStore";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { hasFreshWorkerHeartbeat } from "@/lib/workerHeartbeat";
import { readBackendEnv } from "@/lib/backendEnv";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";
import { buildBrandAlias, brandForName, knownCount } from "@/lib/competitorPosts";
import { scheduleStatus } from "@/lib/competitorSchedule";
import { readCompetitorSchedule } from "@/lib/competitorScheduleServer";
import { estimateProfileRefresh } from "@/lib/profileRefresh";
import { groupCounts, normalizeScope, ownNameSet, platformCountsFor, rowIsOwn, scopeRows } from "@/lib/scope";
import {
  DEFAULT_SORT,
  filterByContentType,
  normalizeLimit,
  normalizeOffset,
  normalizeSort,
  paginatePosts,
  sortPosts,
} from "@/lib/postOrdering";
import { selectInChunks } from "@/lib/supabaseChunk";

export const dynamic = "force-dynamic";
export const revalidate = 0;
// P24: the route fetches every platform row (1,304+ posts) to sort on the server.
export const maxDuration = 60;

const PLATFORMS = ["instagram", "tiktok", "youtube", "facebook"];
const ORGANIC_RUN_TYPES = ["competitor", "competitor_posts"];
const SCAN_RUN_TYPES = [...ORGANIC_RUN_TYPES, "competitor_profiles"];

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

/**
 * Every post for the tab, in id order (PostgREST caps one response at 1000 rows).
 * P19: the full set is fetched so the SERVER can order it before limit/offset; ordering
 * 50 rows by likes was why the feed looked like a top-50 list with no date order.
 */
const POST_COLUMNS = "id, platform, competitor_name, post_url, posted_at, post_date, content_type, product_category, media_type, thumbnail_url, media_urls, preview_cache_key, preview_cache_url, duration_seconds, views, likes, comments, shares, saves, caption, hashtags";
// P24: sorting needs these fields only. Fetching the full card payload for every row moved
// ~2.6 MB through the server; the keys are ~0.3 MB and the full rows are fetched once for
// the page that is actually returned.
const POST_SORT_COLUMNS = "id, platform, competitor_name, posted_at, post_date, content_type, likes, views, comments, shares";

async function pagedSelect(supabase, columns, platform) {
  const rows = [];
  const pageSize = 1000;
  let from = 0;
  while (true) {
    let query = supabase
      .from("competitor_posts")
      .select(columns)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (platform !== "all") query = query.eq("platform", platform);
    const { data, error } = await query;
    if (error) throw new Error(`Failed to query competitor posts: ${error.message}`);
    rows.push(...(data || []));
    if ((data || []).length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

/** Full card rows for the ids on this page, returned in the page's order. */
async function postsByIds(supabase, ids) {
  if (!ids.length) return [];
  // "All" is 1000 ids: one `.in()` would be ~40 KB and PostgREST answers 400.
  const { data, error } = await selectInChunks(supabase, {
    table: "competitor_posts",
    columns: POST_COLUMNS,
    column: "id",
    values: ids,
  });
  if (error) throw new Error(`Failed to query competitor posts: ${error.message}`);
  const byId = new Map((data || []).map((row) => [String(row.id), row]));
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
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

function scanDetailsOf(row) {
  const details = row?.details;
  if (!details) return {};
  let parsed = details;
  if (typeof details === "string") {
    try {
      parsed = JSON.parse(details);
    } catch (_) {
      return {};
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function scanResultsOf(row) {
  const results = scanDetailsOf(row).per_target;
  return Array.isArray(results) ? results : [];
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = (searchParams.get("platform") || "all").toLowerCase();
    const scope = normalizeScope(searchParams.get("scope"));

    const supabase = getServerSupabase();
    const scheduleResult = await readCompetitorSchedule(supabase);
    const schedule = scheduleResult.status;

    let countQuery = supabase.from("competitor_posts").select("id", { count: "exact", head: true });
    if (platform !== "all") {
      countQuery = countQuery.eq("platform", platform);
    }

    const [countRes, platformCounts, platformRows, competitorRows] = await Promise.all([
      countQuery,
      postsByPlatform(supabase),
      configuredPlatformRows(supabase),
      supabase.from("competitors").select("name,platform,handle,profile_url,is_active"),
    ]);
    const totalPosts = countRes.count || 0;
    const activeCounts = Object.fromEntries(PLATFORMS.map((platform) => [platform, 0]));
    for (const row of competitorRows.data || []) {
      const rowPlatform = String(row?.platform || "").toLowerCase();
      if (rowPlatform in activeCounts && row?.is_active !== false) {
        activeCounts[rowPlatform] += 1;
      }
    }
    const profileEstimate = estimateProfileRefresh(activeCounts);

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
          .select("id,status,started_at,finished_at,error_msg,details,run_type,source,posts_added")
          .eq("platform", "all")
          .in("run_type", SCAN_RUN_TYPES)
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

    // P19: order on the server (effective date, fallback post_date, nulls last, id tie),
    // then slice. The browser only renders what it is given.
    const sort = normalizeSort(searchParams.get("sort") || DEFAULT_SORT);
    const limit = normalizeLimit(searchParams.get("limit"));
    const offset = normalizeOffset(searchParams.get("offset"));
    const contentType = (searchParams.get("contentType") || "all").toLowerCase();
    // P24: sort keys only, then the full card columns for this page. The independent
    // count queries above already run in the same Promise.all.
    const allRows = await pagedSelect(supabase, POST_SORT_COLUMNS, platform);
    const { data: ownRows } = await supabase.from("competitors").select("name").eq("is_own", true);
    const ownNames = ownNameSet((ownRows || []).map((row) => row.name));
    // P31: filter by scope BEFORE sorting/paging so totals and counts describe the whole
    // scope. The browser no longer filters the loaded page.
    const scopedRows = scopeRows(allRows, scope, ownNames);
    const scopedPlatformCounts = platformCountsFor(scopedRows);
    const visibleRows = filterByContentType(scopedRows, contentType);
    // P31c: per-competitor counts for the pickers (real scope totals, not the page).
    if (searchParams.get("countsOnly") === "1" && searchParams.get("groupBy") === "competitor") {
      return NextResponse.json({
        countsOnly: true, scope, platform,
        counts: groupCounts(visibleRows),
        total: visibleRows.length,
        ownBrands: [...new Set((ownRows || []).map((row) => row.name))],
      });
    }
    const page = paginatePosts(sortPosts(visibleRows, sort), { offset, limit });
    const rows = await postsByIds(supabase, page.rows.map((row) => row.id));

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

    const scanDetails = scanDetailsOf(scanRow);
    const onDemandWorker = onDemandWorkerActive(process.env);
    await wakeIfStaleQueue({
      enabled: onDemandWorker,
      status: scanRow?.status,
      queuedAt: scanRow?.started_at,
      source: "competitors-stale",
      id: scanRow?.id,
      attemptStore: createSupabaseWakeAttemptStore(supabase),
      isHeartbeatFresh: () => hasFreshWorkerHeartbeat(supabase),
    });

    return NextResponse.json({
      status: scraperStatus,
      lastRun: lastSync || "Not run yet",
      lastSync,
      postsIngested: totalPosts,
      platformCounts: scope === "all" ? platformCounts : scopedPlatformCounts,
      scope,
      platformRows,
      youtube: { rows: platformRows.youtube || 0, ...youtubeInputs() },
      schedule,
      onDemandWorker,
      profileEstimate,
      scan: {
        runId: scanRow?.id || null,
        status: scanRow?.status || null,
        runType: scanRow?.run_type || null,
        startedAt: scanRow?.started_at || null,
        finishedAt: scanRow?.finished_at || null,
        error: scanRow?.error_msg || null,
        results: scanResultsOf(scanRow),
        postsAdded: Number(scanRow?.posts_added) || 0,
        costUsd: Number.isFinite(Number(scanDetails.cost_usd)) ? Number(scanDetails.cost_usd) : null,
        stoppedReason: scanDetails.stopped_reason || null,
        cancelled: scanDetails.cancelled === true,
        skippedTargets: Number.isFinite(Number(scanDetails.skipped_targets))
          ? Number(scanDetails.skipped_targets)
          : null,
        cancelled: Boolean(scanDetails.cancelled),
        cancelRequested: Boolean(scanDetails.cancel_requested),
        stoppedReason: scanDetails.stopped_reason || null,
        skippedTargets: Number.isFinite(Number(scanDetails.skipped_targets))
          ? Number(scanDetails.skipped_targets)
          : null,
      },
      // P19: the true total for the platform tab and the slice that was returned.
      ownBrands: [...new Set((ownRows || []).map((row) => row.name))],
      total: page.total,
      offset: page.offset,
      limit: page.limit,
      sort,
      contentType,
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
        schedule: scheduleStatus(null),
        onDemandWorker: onDemandWorkerActive(process.env),
        scan: { runId: null, status: null, results: [] },
        total: 0,
        offset: 0,
        limit: 50,
        sort: "newest",
        scope: "all",
        posts: [],
        error: err.message,
      },
      { status: 500 },
    );
  }
}

export async function POST(request) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    let days = null;
    if (body?.days !== undefined && body?.days !== null) {
      days = normalizeScrapeDays(body.days);
      if (days === null) {
        return NextResponse.json(
          { error: "days must be one of 7, 14 or 30" },
          { status: 400 },
        );
      }
    }

    const supabase = getServerSupabase();
    const runId = crypto.randomUUID();
    const runRow = {
      id: runId,
      platform: "all",
      run_type: "competitor_posts",
      source: "frontend_manual_trigger",
      status: "queued",
      started_at: new Date().toISOString(),
    };
    if (days !== null) runRow.details = { days };
    const { error: runErr } = await supabase.from("scraper_runs").insert(runRow);

    if (runErr) {
      return NextResponse.json({ error: `Failed to queue scraper: ${runErr.message}` }, { status: 500 });
    }

    // P6 STEP 1c: start the scan the same way the ad check starts, instead of leaving
    // the row for a worker that may not be running. The claim is atomic, so if a worker
    // already took the row this process exits without doing anything.
    const launched = launchBackend("competitors.ingest_competitor", ["--run-id", runId]);
    const heartbeatFresh = onDemandWakeProvider(process.env) === "fly"
      ? await hasFreshWorkerHeartbeat(supabase)
      : false;
    await wakeWorkerSafely({ source: "competitors", runId, heartbeatFresh });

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
