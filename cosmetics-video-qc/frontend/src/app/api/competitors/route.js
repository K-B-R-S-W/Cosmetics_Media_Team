import { NextResponse, after } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { launchBackend } from "@/lib/backendLauncher";
import { onDemandWorkerActive } from "@/lib/onDemandWorker";
import { normalizeScrapeDays } from "@/lib/scrapeWindow";
import { wakeIfStaleQueue } from "@/lib/staleQueueWake";
import { createSupabaseWakeAttemptStore } from "@/lib/wakeAttemptStore";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { hasFreshWorkerHeartbeat } from "@/lib/workerHeartbeat";
import { readBackendEnv } from "@/lib/backendEnv";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";
import { buildBrandAlias, brandForName, knownCount } from "@/lib/competitorPosts";
import { scheduleStatus } from "@/lib/competitorSchedule";
import { SECTION_SOCIAL, loadScope, nameKey } from "@/lib/competitorScope";
import { readCompetitorSchedule } from "@/lib/competitorScheduleServer";
import { estimateProfileRefresh } from "@/lib/profileRefresh";
import { detailsWithScope, scopeKey } from "@/lib/runScope";
import { groupCounts, normalizeScope, ownNameSet, platformCountsFor, scopeRows } from "@/lib/scope";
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
import { POST_SORT_COLUMNS, fetchOrderedPostPage } from "@/lib/postPageQuery";
import { createServerTiming } from "@/lib/serverTiming";
import {
  DEFAULT_SCRAPER_HARD_TIMEOUT_SEC,
  pastScraperHardDeadline,
} from "@/lib/competitorProgress";

export const dynamic = "force-dynamic";
export const revalidate = 0;
// P24: the route fetches every platform row (1,304+ posts) to sort on the server.
export const maxDuration = 60;

const PLATFORMS = ["instagram", "tiktok", "youtube", "facebook"];
const ORGANIC_RUN_TYPES = ["competitor", "competitor_posts"];
const SCAN_RUN_TYPES = [...ORGANIC_RUN_TYPES, "competitor_profiles"];
const SCAN_BASE_COLUMNS = "id,status,started_at,finished_at,error_msg,details,run_type,source,posts_added";
const SCAN_PROGRESS_COLUMNS = `${SCAN_BASE_COLUMNS},progress_phase,progress_done,progress_total,progress_label,progress_updated_at`;

let scraperProgressColumnsAvailable = true;

function looksLikeMissingProgressColumn(error) {
  const text = String(error?.message || error || "");
  if (!/progress_/i.test(text)) return false;
  return /does not exist|pgrst204|pgrs204|could not find the|schema cache|42703|undefined column/i.test(text);
}

function resolveScraperHardTimeoutSec(env = process.env) {
  const raw = env.WORKER_SCRAPER_HARD_TIMEOUT_SEC ?? env.SCRAPER_TIMEOUT_SEC;
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SCRAPER_HARD_TIMEOUT_SEC;
}

async function fetchLatestScanRow(supabase) {
  const columns = scraperProgressColumnsAvailable ? SCAN_PROGRESS_COLUMNS : SCAN_BASE_COLUMNS;
  const res = await supabase
    .from("scraper_runs")
    .select(columns)
    .eq("platform", "all")
    .in("run_type", SCAN_RUN_TYPES)
    .order("started_at", { ascending: false })
    .limit(1);
  if (res?.error && scraperProgressColumnsAvailable && looksLikeMissingProgressColumn(res.error)) {
    scraperProgressColumnsAvailable = false;
    return supabase
      .from("scraper_runs")
      .select(SCAN_BASE_COLUMNS)
      .eq("platform", "all")
      .in("run_type", SCAN_RUN_TYPES)
      .order("started_at", { ascending: false })
      .limit(1);
  }
  return res;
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

/**
 * Every post for the tab, in id order (PostgREST caps one response at 1000 rows).
 * P19: the full set is fetched so the SERVER can order it before limit/offset; ordering
 * 50 rows by likes was why the feed looked like a top-50 list with no date order.
 */
const POST_COLUMNS = "id, platform, competitor_name, post_url, posted_at, post_date, content_type, product_category, media_type, thumbnail_url, media_urls, preview_cache_key, preview_cache_url, duration_seconds, views, likes, comments, shares, saves, caption, hashtags";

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
    const timing = createServerTiming();
    const sort = normalizeSort(searchParams.get("sort") || DEFAULT_SORT);
    const limit = normalizeLimit(searchParams.get("limit"));
    const offset = normalizeOffset(searchParams.get("offset"));
    const contentType = (searchParams.get("contentType") || "all").toLowerCase();

    let countQuery = supabase.from("competitor_posts").select("id", { count: "exact", head: true });
    if (platform !== "all") {
      countQuery = countQuery.eq("platform", platform);
    }

    const [scheduleResult, countRes, platformCounts, competitorRes, scraperData, compScope] = await Promise.all([
      timing.measure("schedule", readCompetitorSchedule(supabase)),
      timing.measure("count", countQuery),
      timing.measure("platformCounts", postsByPlatform(supabase)),
      timing.measure("competitors", supabase
        .from("competitors")
        .select("name,platform,handle,profile_url,is_active,is_own")),
      timing.measure("scraperRuns", Promise.all([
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
          .in("status", ["success", "partial"])
          .not("finished_at", "is", null)
          .order("finished_at", { ascending: false })
          .limit(1),
        fetchLatestScanRow(supabase),
      ])).catch(() => null),
      // The shared visible/counted rule. A failure here must not take the page down.
      timing.measure("scope", loadScope(supabase).catch(() => null)),
    ]);
    const schedule = scheduleResult.status;
    let totalPosts = countRes.count || 0;
    const competitorRows = competitorRes.data || [];
    const platformRows = Object.fromEntries(PLATFORMS.map((name) => [name, 0]));
    const activeCounts = Object.fromEntries(PLATFORMS.map((name) => [name, 0]));
    for (const row of competitorRows) {
      const rowPlatform = String(row?.platform || "").toLowerCase();
      if (rowPlatform in platformRows) platformRows[rowPlatform] += 1;
      if (rowPlatform in activeCounts && row?.is_active !== false) {
        activeCounts[rowPlatform] += 1;
      }
    }
    // Brands switched off (Active off, or the Social switch off) are hidden everywhere.
    // Their data stays in the database and returns when the switch goes back on.
    const hiddenBrands = new Set(compScope ? compScope.hiddenNames(SECTION_SOCIAL) : []);
    const earlyAlias = buildBrandAlias(competitorRows);
    const isHiddenPost = (row) =>
      hiddenBrands.size > 0 && hiddenBrands.has(nameKey(brandForName(row?.competitor_name, earlyAlias)));
    const hideSwitchedOff = (list) => (hiddenBrands.size ? list.filter((row) => !isHiddenPost(row)) : list);
    let platformCountsShown = platformCounts;
    if (hiddenBrands.size) {
      const everything = await timing.measure(
        "visibleCounts",
        pagedSelect(supabase, "id,competitor_name,platform", "all"),
      );
      const shown = hideSwitchedOff(everything);
      platformCountsShown = Object.fromEntries(PLATFORMS.map((name) => [name, shown.filter((row) => row.platform === name).length]));
      totalPosts = platform === "all" ? shown.length : (platformCountsShown[platform] ?? 0);
    }
    const ownRows = competitorRows.filter((row) => row?.is_own === true);
    const ownBrands = [...new Set(ownRows.map((row) => row.name))];
    const ownNames = ownNameSet(ownBrands);
    const profileEstimate = estimateProfileRefresh(activeCounts);

    let scraperStatus = "STANDBY";
    let lastSync = null;
    let scanRow = null;
    try {
      const scraperResults = scraperData || [];
      const runningRuns = scraperResults[0]?.data;
      const finishedRuns = scraperResults[1]?.data;
      const scanRows = scraperResults[2]?.data;
      if (runningRuns && runningRuns.length > 0) {
        scraperStatus = runningRuns[0].status === "queued" ? "QUEUED" : "RUNNING";
      }
      if (finishedRuns && finishedRuns.length > 0) {
        lastSync = finishedRuns[0].finished_at || null;
      }
      scanRow = (scanRows || [])[0] || null;
    } catch (_) {}

    // P31c: per-competitor counts for the pickers (real scope totals, not the page).
    if (searchParams.get("countsOnly") === "1" && searchParams.get("groupBy") === "competitor") {
      const countsRows = await timing.measure(
        "countsRows",
        pagedSelect(supabase, "id,competitor_name,platform,content_type", platform),
      );
      const countScoped = scopeRows(hideSwitchedOff(countsRows), scope, ownNames);
      const countVisible = filterByContentType(countScoped, contentType);
      const response = NextResponse.json({
        countsOnly: true, scope, platform,
        counts: groupCounts(countVisible),
        total: countVisible.length,
        ownBrands,
      });
      response.headers.set("Cache-Control", "private, max-age=30, stale-while-revalidate=30");
      return timing.apply(response);
    }

    const resolvePage = async () => {
      if (scope === "all" && !hiddenBrands.size) {
        const dbPage = await fetchOrderedPostPage(supabase, {
          platform, sort, limit, offset, contentType, scope, totalWhenUnfiltered: totalPosts,
        });
        if (dbPage.mode === "db") return dbPage;
      }
      const allRows = await pagedSelect(supabase, POST_SORT_COLUMNS, platform);
      const scopedRows = scopeRows(hideSwitchedOff(allRows), scope, ownNames);
      const visibleRows = filterByContentType(scopedRows, contentType);
      const orderedPage = paginatePosts(sortPosts(visibleRows, sort), { offset, limit });
      return {
        mode: "fallback",
        rows: orderedPage.rows,
        total: orderedPage.total,
        offset: orderedPage.offset,
        limit: orderedPage.limit,
        scopedPlatformCounts: platformCountsFor(scopedRows),
      };
    };

    const [page] = await Promise.all([
      timing.measure("page", resolvePage()),
      timing.measure("wake", wakeIfStaleQueue({
        enabled: onDemandWorkerActive(process.env),
        status: scanRow?.status,
        queuedAt: scanRow?.started_at,
        source: "competitors-stale",
        id: scanRow?.id,
        attemptStore: createSupabaseWakeAttemptStore(supabase),
        isHeartbeatFresh: () => hasFreshWorkerHeartbeat(supabase),
      })),
    ]);
    const rows = await timing.measure(
      "rows",
      postsByIds(supabase, page.rows.map((row) => row.id)),
    );

    const alias = earlyAlias;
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
        // Shown but never counted: a Non-direct brand is reference only.
        referenceOnly: compScope ? compScope.isReferenceOnly(brandForName(r.competitor_name, alias), SECTION_SOCIAL) : false,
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
    const hardTimeoutSec = resolveScraperHardTimeoutSec(process.env);
    let workerStalled = false;
    if (scanRow && pastScraperHardDeadline(scanRow, Date.now(), hardTimeoutSec)) {
      workerStalled = !(await hasFreshWorkerHeartbeat(supabase));
    }

    const response = NextResponse.json({
      status: scraperStatus,
      lastRun: lastSync || "Not run yet",
      lastSync,
      postsIngested: totalPosts,
      platformCounts: scope === "all" ? platformCountsShown : (page.scopedPlatformCounts || {}),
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
        cancelled: Boolean(scanDetails.cancelled),
        cancelRequested: Boolean(scanDetails.cancel_requested),
        skippedTargets: Number.isFinite(Number(scanDetails.skipped_targets))
          ? Number(scanDetails.skipped_targets)
          : null,
        hardTimeoutSec,
        workerStalled,
        progress: {
          phase: scanRow?.progress_phase ?? null,
          done: scanRow?.progress_done ?? null,
          total: scanRow?.progress_total ?? null,
          label: scanRow?.progress_label ?? null,
          updatedAt: scanRow?.progress_updated_at ?? null,
        },
      },
      // P19: the true total for the platform tab and the slice that was returned.
      ownBrands,
      total: page.total,
      offset: page.offset,
      limit: page.limit,
      sort,
      contentType,
      posts,
    });
    response.headers.set("Cache-Control", "no-store");
    return timing.apply(response);
  } catch (err) {
    return internalError(err, {
      route: "competitors",
      extra: {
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
      },
    });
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
    // W5: one active run per scope, so a second "scan all" is refused by the DB.
    const key = scopeKey("competitor_posts", "all", "all", days);
    const runRow = {
      id: runId,
      platform: "all",
      run_type: "competitor_posts",
      source: "frontend_manual_trigger",
      status: "queued",
      started_at: new Date().toISOString(),
      scope_key: key,
      details: detailsWithScope(days !== null ? { days } : {}, key),
    };
    const { error: runErr } = await supabase.from("scraper_runs").insert(runRow);

    if (runErr) {
      if (/duplicate key|23505/i.test(runErr.message || "")) {
        return NextResponse.json(
          { error: "A competitor scan is already queued or running.", status: "already_running" },
          { status: 409 },
        );
      }
      return internalError(runErr, { route: "competitors" });
    }

    // P6 STEP 1c: start the scan the same way the ad check starts, instead of leaving
    // the row for a worker that may not be running. The claim is atomic, so if a worker
    // already took the row this process exits without doing anything.
    const launched = launchBackend("competitors.ingest_competitor", ["--run-id", runId]);
    // W3: never block the submit response on the wake; report failure on the row.
    after(async () => {
      await wakeWorkerSafely({
        source: "competitors",
        runId,
        wakeErrorWriter: async ({ message }) => {
          await supabase
            .from("scraper_runs")
            .update({ wake_error: message })
            .eq("id", runId)
            .eq("status", "queued");
        },
      });
    });

    return NextResponse.json({
      success: true,
      runId,
      message: "Competitor scan queued.",
      status: "QUEUED",
      ...launched,
    });
  } catch (err) {
    return internalError(err, { route: "competitors" });
  }
}
