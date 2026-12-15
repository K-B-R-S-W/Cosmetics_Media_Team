import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { groupCounts, normalizeScope, ownNameSet, rowIsOwn, scopeRows } from "@/lib/scope";
import { getServerSupabase } from "@/lib/supabaseServer";
import { adPreview, buildAdDetails } from "@/lib/adDetails";
import {
  applyPerSourceLimit,
  latestCaptureBySource,
  perSourceCounts,
  sourceKey,
} from "@/lib/adVisibility";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";
import { effectiveAdStatus, referenceDateFor, statusSortDate } from "@/lib/adStatus";
import { mapChunksInOrder } from "@/lib/supabaseChunk";
import { SNAPSHOT_ID_CHUNK, pagedSnapshotChunk } from "@/lib/adSnapshots";
import { createServerTiming } from "@/lib/serverTiming";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { SECTION_ADS, loadScope, nameKey } from "@/lib/competitorScope";
import { detailsWithScope, scopeKey } from "@/lib/runScope";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

/** Newest rows kept per (competitor, source) before the per-source visible rule runs. */
const PER_SOURCE_LIMIT = 300;

// Migration 065 column. Selected only once the database is known to have it, so the page
// keeps working before the migration is applied.
const RETURNED_COLUMN = "last_returned_capture_id";
let returnedColumnState = { ok: null, checkedAt: 0 };
const RETURNED_COLUMN_RECHECK_MS = 60_000;

async function listColumns(supabase) {
  const now = Date.now();
  const stale = returnedColumnState.ok !== true && now - returnedColumnState.checkedAt > RETURNED_COLUMN_RECHECK_MS;
  if (returnedColumnState.ok === null || stale) {
    const probe = await supabase.from("competitor_ads").select(RETURNED_COLUMN).limit(1);
    returnedColumnState = { ok: !probe.error, checkedAt: now };
  }
  return returnedColumnState.ok ? `${LIST_COLUMNS},${RETURNED_COLUMN}` : LIST_COLUMNS;
}

// P28: the list never selects raw_json/creative_urls (the details route loads them).
const LIST_COLUMNS = [
  "id", "competitor_name", "platform", "source", "ad_archive_id", "ad_text", "ad_format",
  "cta_text", "publisher_platforms", "is_active", "start_date", "end_date", "ad_detail_url",
  "landing_url", "headline", "description", "advertiser_id", "advertiser_name", "first_shown",
  "last_shown", "surface", "regions", "youtube_video_id", "youtube_duration_seconds",
  "image_urls", "metrics", "captured_at", "last_seen_at", "country_captured", "reach_estimate",
  "spend_range", "budget_tier", "variations_count", "match_method", "creative_urls",
  // P29: only the raw keys the tiles, the Google card click and the dialog header use.
  "raw_ad_url:raw_json->>adUrl",
  "raw_advertiser_name:raw_json->>advertiserName",
  "raw_advertiser_id:raw_json->>advertiserId",
  "raw_is_verified:raw_json->>isVerified",
  "raw_days_shown:raw_json->>daysShown",
  "raw_landing_domain:raw_json->>landingDomain",
  "raw_ad_format:raw_json->>adFormat",
  "raw_headline:raw_json->>headline",
  "raw_body:raw_json->>body",
  "raw_first_shown:raw_json->>firstShown",
  "raw_last_shown:raw_json->>lastShown",
  "raw_creative_id:raw_json->>creativeId",
  "raw_region_stats:raw_json->>regionStats",
].join(",");

/** P29: rebuild the slim `google.raw` shape existing components already read. */
function slimRaw(row) {
  const raw = {
    adUrl: row.raw_ad_url || undefined,
    advertiserName: row.raw_advertiser_name || undefined,
    advertiserId: row.raw_advertiser_id || undefined,
    isVerified: row.raw_is_verified === "true" ? true : row.raw_is_verified === "false" ? false : undefined,
    daysShown: row.raw_days_shown === null || row.raw_days_shown === undefined || row.raw_days_shown === "" ? undefined : Number(row.raw_days_shown),
    landingDomain: row.raw_landing_domain || undefined,
    adFormat: row.raw_ad_format || undefined,
    headline: row.raw_headline || undefined,
    body: row.raw_body || undefined,
    firstShown: row.raw_first_shown || undefined,
    lastShown: row.raw_last_shown || undefined,
    creativeId: row.raw_creative_id || undefined,
    regionStats: row.raw_region_stats || undefined,
  };
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined));
}

/**
 * P9 STEP 1 — the snapshot rows of these ads.
 *
 * `competitor_ad_snapshots` is the only table that records "this ad was kept in this
 * capture". The newest capture is chosen per (competitor, platform/source) in
 * `lib/adVisibility`, because each source writes its own capture for the same competitor
 * and a newer TikTok/Google run used to hide every Meta ad.
 */
async function snapshotRows(supabase, rows) {
  const adIds = rows.map((row) => row.id).filter(Boolean);
  if (!adIds.length) return [];
  const results = await mapChunksInOrder(
    adIds,
    (chunk) => pagedSnapshotChunk(supabase, chunk),
    { size: SNAPSHOT_ID_CHUNK },
  );
  // History is a nice-to-have: without it, show the rows rather than fail the page.
  if (results.some((result) => result?.error)) return [];
  return results.flatMap((result) => result?.data || []);
}

/**
 * P9 STEP 1 — the rows to show.
 *
 * 1. read the newest rows over all sources;
 * 2. fill every (competitor, source) group with its own newest PER_SOURCE_LIMIT rows;
 * 3. keep an ad only when it belongs to the newest capture OF ITS OWN SOURCE.
 * The old rule compared captures across the whole competitor, so the newer TikTok/Google
 * capture hid every Meta ad (Janet lost 5 of 5 Meta ads).
 */
async function selectVisibleRows(supabase, applyFilters) {
  const columns = await listColumns(supabase);
  const initial = await applyFilters(supabase.from("competitor_ads").select(columns))
    .order("last_seen_at", { ascending: false })
    .order("captured_at", { ascending: false })
    .limit(PER_SOURCE_LIMIT);
  const { error } = initial;
  if (error) throw new Error(`Failed to query competitor ads: ${error.message}`);
  const rows = await fillSourceGroups(supabase, applyFilters, initial.data || [], columns);
  const limited = applyPerSourceLimit(rows, PER_SOURCE_LIMIT);
  const snapshots = await snapshotRows(supabase, limited.rows);
  return latestCaptureBySource(limited.rows, snapshots);
}

/** Fetch the rest of every (competitor, source) group in one request per group. */
async function fillSourceGroups(supabase, applyFilters, rows, columns = LIST_COLUMNS) {
  const groups = [...new Set(rows.map((row) => `${row.competitor_name}::${sourceKey(row)}`))];
  if (!groups.length) return rows;
  const seen = new Set(rows.map((row) => String(row.id)));
  const results = await mapChunksInOrder(groups, async (chunk) => {
    const group = chunk[0];
    const split = group.indexOf("::");
    const competitorName = group.slice(0, split);
    const key = group.slice(split + 2);
    const [platform, source] = key.split(":");
    if (!competitorName) return [];
    let builder = applyFilters(supabase.from("competitor_ads").select(columns))
      .eq("competitor_name", competitorName)
      .eq("platform", platform);
    builder = source ? builder.eq("source", source) : builder.is("source", null);
    const { data } = await builder
      .order("last_seen_at", { ascending: false })
      .order("captured_at", { ascending: false })
      .limit(PER_SOURCE_LIMIT);
    return data || [];
  }, { size: 1, concurrency: 6 });
  const extra = [];
  for (const data of results) {
    for (const row of data || []) {
      if (seen.has(String(row.id))) continue;
      seen.add(String(row.id));
      extra.push(row);
    }
  }
  return [...rows, ...extra];
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = (searchParams.get("platform") || "all").toLowerCase();
    const status = (searchParams.get("status") || "all").toLowerCase();
    const competitor = searchParams.get("competitor");
    // P24: the badges need light counts on mount; no details/presigning is built.
    const countsOnly = searchParams.get("countsOnly") === "1";
    const scope = normalizeScope(searchParams.get("scope"));

    const supabase = getServerSupabase();
    const timing = createServerTiming();

    // P11: the stored is_active column is never false for Google/TikTok (the scrapers write
    // True), so it cannot filter. Only the platform and competitor filters reach SQL; the
    // effective status is derived per row from the platform's own dates below.
    const applyFilters = (builder) => {
      let filtered = builder;
      if (platform !== "all") {
        filtered = filtered.eq("platform", ["meta", "facebook", "instagram"].includes(platform) ? "meta" : platform);
      }
      if (competitor && competitor.trim()) filtered = filtered.ilike("competitor_name", `%${competitor.trim()}%`);
      return filtered;
    };

    const [countResult, visibleResult, competitorResult, adScope] = await Promise.all([
      timing.measure("count", applyFilters(
        supabase.from("competitor_ads").select("id", { count: "exact", head: true }),
      )),
      timing.measure("visible", selectVisibleRows(supabase, applyFilters)),
      timing.measure("competitors", supabase.from("competitors").select("name,is_own")),
      // The shared visible/counted rule; a failure must not take the page down.
      timing.measure("scope", loadScope(supabase).catch(() => null)),
    ]);
    if (countResult.error) throw new Error(`Failed to count competitor ads: ${countResult.error.message}`);
    const {
      visible: visibleRows, excluded: excludedRows, historicalReason, captureByAd, latestByGroup,
    } = visibleResult;
    const ownRows = (competitorResult.data || []).filter((row) => row?.is_own === true);
    const ownNames = ownNameSet(ownRows.map((row) => row.name));
    // P31: scope is applied on the server before counts and mapping.
    // Stored ads the newest scan of their source no longer lists are NOT dropped: they
    // go to Historical (never Active) so every saved ad is reachable on the page.
    // A brand switched off (Active off, or the Ads switch off) is hidden; its ads stay stored.
    const hiddenAdBrands = new Set(adScope ? adScope.hiddenNames(SECTION_ADS) : []);
    const notHidden = (list) =>
      hiddenAdBrands.size ? list.filter((row) => !hiddenAdBrands.has(nameKey(row.competitor_name))) : list;
    const scopedRows = scopeRows(notHidden([...visibleRows, ...excludedRows]), scope, ownNames);
    // The stored-ads total also leaves out brands that are switched off.
    let storedTotal = countResult.count || 0;
    if (hiddenAdBrands.size) {
      const hiddenNamesExact = [...new Set(
        (competitorResult.data || [])
          .map((row) => row?.name)
          .filter((name) => name && hiddenAdBrands.has(nameKey(name))),
      )];
      if (hiddenNamesExact.length) {
        const hiddenCount = await applyFilters(
          supabase.from("competitor_ads").select("id", { count: "exact", head: true }),
        ).in("competitor_name", hiddenNamesExact);
        if (!hiddenCount.error) storedTotal = Math.max(0, storedTotal - (hiddenCount.count || 0));
      }
    }

    if (countsOnly && searchParams.get("groupBy") !== "competitor") {
      let activeCount = 0;
      for (const r of scopedRows) {
        if (historicalReason.has(String(r.id))) continue;
        const capture = captureByAd.get(String(r.id))
          || latestByGroup.get(`${String(r.competitor_name || "")}::${sourceKey(r)}`)
          || null;
        const referenceDate = referenceDateFor(
          r,
          capture || latestByGroup.get(`${String(r.competitor_name || "")}::${sourceKey(r)}`),
        );
        if (effectiveAdStatus(r, referenceDate).isActive) activeCount += 1;
      }
      const counts = { active: activeCount, inactive: scopedRows.length - activeCount, total: scopedRows.length };
      const statusAsOf = [...latestByGroup.values()].map((entry) => entry.capturedAt).filter(Boolean).sort().pop() || null;
      const response = NextResponse.json({
        countsOnly: true,
        ownBrands: [...new Set(ownRows.map((row) => row.name))],
        totalAds: counts.total,
        counts,
        status: "all",
        statusAsOf,
        olderCaptureExcluded: excludedRows.length,
        totalStored: storedTotal,
        platforms: [...new Set(scopedRows.map((row) => row.platform))].sort(),
        scope,
        competitorCounts: [],
        ads: [],
      });
      response.headers.set("Cache-Control", "private, max-age=30, stale-while-revalidate=30");
      return timing.apply(response);
    }

    const previewUrls = new Map();
    const presignPreview = async (key) => {
      if (!key || !isStorageConfigured()) return null;
      if (!previewUrls.has(key)) {
        try {
          previewUrls.set(key, await presignGet(key));
        } catch (_) {
          // Storage unreachable: the UI simply falls back to the live Meta URL.
          previewUrls.set(key, null);
        }
      }
      return previewUrls.get(key);
    };

    // P29: expose the slim raw object under the same `raw_json` key the mapper reads.
    const ads = await Promise.all(scopedRows.map((row) => ({ ...row, raw_json: slimRaw(row) })).map(async (r) => {
      // P4.1 A2: no defaulted format and a real "days running" (NULL when unknown).
      const start = r.start_date ? new Date(`${String(r.start_date).slice(0, 10)}T00:00:00Z`) : null;
      const end = r.end_date ? new Date(`${String(r.end_date).slice(0, 10)}T00:00:00Z`) : null;
      const until = end && end.getTime() < Date.now() ? end : new Date();
      const daysRunning = start && !Number.isNaN(start.getTime())
        ? Math.max(0, Math.round((until.getTime() - start.getTime()) / 86400000))
        : null;
      const capture = captureByAd.get(String(r.id))
        || latestByGroup.get(`${String(r.competitor_name || "")}::${sourceKey(r)}`)
        || null;
      // P11: the real status comes from the platform's own dates, judged against the newest
      // capture of THIS ad's source. The stored row is only read, never changed.
      const referenceDate = referenceDateFor(
        r,
        capture || latestByGroup.get(`${String(r.competitor_name || "")}::${sourceKey(r)}`),
      );
      const heldBack = historicalReason.get(String(r.id)) || null;
      const effective = heldBack
        ? {
          isActive: false,
          basis: heldBack === "not_returned"
            ? "no longer returned by the ad library in the newest check"
            : "belongs to an earlier check",
        }
        : effectiveAdStatus(r, referenceDate);
      // P4.2 STEP 2: the preview is decided once, by kind, so a video never becomes an
      // <img> src. The cached poster (our storage) is preferred over the live Meta URL.
      const previewCacheUrl = await presignPreview((r.metrics || {}).preview_cache_key || null);
      const preview = adPreview(r.raw_json || {}, {
        creativeUrls: r.creative_urls || [],
        adArchiveId: r.ad_archive_id,
        previewCacheUrl,
        previewSourceUrl: (r.metrics || {}).preview_source_url || null,
      });
      const raw = r.raw_json && typeof r.raw_json === "object" ? r.raw_json : {};
      const metrics = r.metrics && typeof r.metrics === "object" ? r.metrics : {};
      const isTikTok = r.platform === "tiktok";
      const isGoogle = r.platform === "google";
      const googleImageUrls = Array.isArray(r.image_urls) ? r.image_urls : [];
      const youtubeId = r.youtube_video_id || null;
      const googlePoster = youtubeId
        ? `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`
        : (googleImageUrls[0] || null);
      const previewForAd = isGoogle ? {
        kind: youtubeId ? "video" : (googlePoster ? "image" : "none"),
        posterUrl: googlePoster,
        imageUrls: youtubeId ? [googlePoster] : googleImageUrls,
        videoUrls: youtubeId ? [`https://www.youtube.com/watch?v=${youtubeId}`] : [],
      } : preview;
      // P5.1: the TikTok dialog/card needs the stored metrics and raw payload; the
      // Meta-shaped `details` groups do not carry them, so they used to be dropped here.
      const tiktok = isTikTok ? {
        metrics,
        raw,
        firstSeen: r.captured_at || raw.scrapedAt || null,
        lastSeen: r.last_seen_at || null,
        source: r.source || null,
        matchMethod: metrics.match_method || null,
        countryCaptured: r.country_captured || null,
        countries: Array.isArray(raw.countries) ? raw.countries : [],
        region: raw.region || null,
        landingUrl: raw.landingPageUrl || null,
        landingDomain: raw.landingDomain || null,
        postUrl: r.source === "tiktok_spark" ? (r.ad_detail_url || raw.url || null) : null,
        creativeCenterUrl: r.source === "tiktok_creative_center"
          ? (r.ad_detail_url || raw.url || null)
          : null,
        durationSeconds: raw.durationSeconds ?? null,
        objective: raw.objective || null,
        objectives: Array.isArray(raw.objectives) ? raw.objectives : [],
        industry: raw.industry || null,
        industryId: raw.industryId || null,
        industryGroup: raw.industryGroup || null,
        adLanguage: raw.adLanguage || raw.ad_language || null,
        budgetLevel: metrics.budget_level || r.budget_tier || null,
        brandName: raw.brandName || null,
        music: metrics.music
          || (raw.music && typeof raw.music === "object" ? raw.music.title : raw.music)
          || null,
        coverUrl: raw.coverUrl || raw.image_url || null,
        videoUrls: ["videoUrl1080p", "videoUrl720p", "videoUrl540p", "videoUrl480p", "videoUrl360p"]
          .map((key) => raw[key])
          .filter((url) => typeof url === "string" && url.startsWith("http")),
      } : null;
      return {
        id: r.id,
        competitor: r.competitor_name,
        // Non-direct: shown, never counted.
        referenceOnly: adScope ? adScope.isReferenceOnly(r.competitor_name, SECTION_ADS) : false,
        isOwn: rowIsOwn(r, ownNames),
        platform: r.platform,
        adArchiveId: r.ad_archive_id,
        source: r.source,
        adText: r.ad_text || "",
        adFormat: r.ad_format || null,
        ctaText: r.cta_text || null,
        publisherPlatforms: r.publisher_platforms || [],
        // P11: the EFFECTIVE value everywhere the UI reads it.
        isActive: effective.isActive,
        statusBasis: effective.basis,
        // "not_returned" | "older_scan" | null: why a stored ad sits in Historical even
        // though no end date was reported.
        historicalReason: heldBack,
        storedIsActive: r.is_active ?? null,
        referenceDate,
        statusSortDate: statusSortDate(r),
        startDate: r.start_date || null,
        endDate: r.end_date || null,
        daysRunning,
        variants: (r.metrics || {}).collationCount ?? null,
        reachEstimate: r.reach_estimate || null,
        spendRange: r.spend_range || null,
        budgetTier: r.budget_tier || null,
        creativeUrls: r.creative_urls || [],
        adDetailUrl: r.ad_detail_url || null,
        capturedAt: r.captured_at,
        lastSeenAt: r.last_seen_at,
        // Which capture this ad was kept in and the limit that capture used.
        captureId: capture?.captureId ?? null,
        capturedAtCapture: capture?.capturedAt ?? null,
        adsPerCompetitor: capture?.adsPerCompetitor ?? null,
        // P4.2 STEP 2c: the cached poster (our storage) wins over the live Meta URL,
        // because a Meta CDN link expires.
        previewCacheUrl,
        preview: previewForAd,
        tiktok,
        headline: r.headline || null,
        description: r.description || null,
        landingUrl: r.landing_url || null,
        youtubeVideoId: youtubeId,
        youtubeDurationSeconds: r.youtube_duration_seconds ?? null,
        imageUrls: googleImageUrls,
        advertiserId: r.advertiser_id || null,
        advertiserName: r.advertiser_name || null,
        regions: r.regions || [],
        firstShown: r.first_shown || null,
        lastShown: r.last_shown || null,
        variationsCount: r.variations_count ?? null,
        surface: r.surface || null,
        matchMethod: r.match_method || null,
        google: isGoogle ? { metrics, raw } : null,
        // P4.1 A2 follow-up: every non-empty stored field, grouped for the dialog.
        details: {
          ...buildAdDetails(r.raw_json || {}, {
            platform: r.platform,
            adArchiveId: r.ad_archive_id,
            adText: r.ad_text,
            adFormat: r.ad_format,
            ctaText: r.cta_text,
            publisherPlatforms: r.publisher_platforms || [],
            isActive: effective.isActive,
            statusBasis: effective.basis,
            storedIsActive: r.is_active ?? null,
            startDate: r.start_date,
            endDate: r.end_date,
            daysRunning,
            countryCaptured: r.country_captured,
            creativeUrls: r.creative_urls || [],
            previewCacheUrl,
          }),
          preview: previewForAd,
        },
      };
    }));

    // P11: counts are computed BEFORE the status filter (platform + competitor filters still
    // apply), so the two tabs can print their numbers in one request.
    const activeAds = ads.filter((ad) => ad.isActive);
    const inactiveAds = ads.filter((ad) => !ad.isActive);
    const counts = { active: activeAds.length, inactive: inactiveAds.length, total: ads.length };
    // Rows the newest capture of their source did not return are listed in Historical
    // (historicalReason says why). The capture now records every ad the actor returned, so
    // an ad cut by the ads-per-competitor limit is still Active; only an ad the actor no
    // longer lists (or an older row with no marker) lands here.
    const olderCaptureExcluded = excludedRows.length;

    const shownAds = status === "active"
      ? activeAds
      : (status === "inactive"
        ? [...inactiveAds].sort((a, b) => String(b.statusSortDate || "").localeCompare(String(a.statusSortDate || "")))
        : ads);

    if (countsOnly && searchParams.get("groupBy") === "competitor") {
      const response = NextResponse.json({
        countsOnly: true, scope,
        counts: groupCounts(shownAds),
        total: shownAds.length,
        platforms: [...new Set(shownAds.map((ad) => ad.platform))].sort(),
        ownBrands: [...new Set(ownRows.map((row) => row.name))],
      });
      response.headers.set("Cache-Control", "private, max-age=30, stale-while-revalidate=30");
      return timing.apply(response);
    }

    // The most recent capture the status was judged against, in Sri Lanka time.
    const statusAsOf = [...latestByGroup.values()]
      .map((entry) => entry.capturedAt)
      .filter(Boolean)
      .sort()
      .pop() || null;

    const response = NextResponse.json({
      // The badge counts what is actually shown (each source's latest capture).
      ownBrands: [...new Set(ownRows.map((row) => row.name))],
      totalAds: shownAds.length,
      scope,
      counts,
      status,
      statusAsOf,
      olderCaptureExcluded,
      totalStored: storedTotal,
      platforms: [...new Set(shownAds.map((ad) => ad.platform))].sort(),
      // P9 STEP 1: "Meta 4 · TikTok 3 · Google 2" next to the competitor name.
      competitorCounts: [...new Set(shownAds.map((ad) => ad.competitor))].sort().map((name) => ({
        competitor: name,
        sources: perSourceCounts(shownAds.filter((ad) => ad.competitor === name)),
      })),
      ads: shownAds,
    });
    response.headers.set("Cache-Control", "no-store");
    return timing.apply(response);
  } catch (err) {
    return internalError(err, {
      route: "competitors/ads",
      extra: { totalAds: 0, ads: [] },
    });
  }
}

export async function POST(request) {
  try {
    const supabase = getServerSupabase();
    const runId = crypto.randomUUID();
    // W5: one active ads run at a time, enforced by the partial unique index.
    const key = scopeKey("competitor_ads", "all", "all");
    const { error: runErr } = await supabase.from("scraper_runs").insert({
      id: runId,
      platform: "all",
      run_type: "competitor_ads",
      source: "frontend_manual_trigger",
      status: "queued",
      started_at: new Date().toISOString(),
      scope_key: key,
      details: detailsWithScope({}, key),
    });

    if (runErr) {
      if (/duplicate key|23505/i.test(runErr.message || "")) {
        return NextResponse.json(
          { error: "An ad scan is already queued or running.", status: "already_running" },
          { status: 409 },
        );
      }
      return internalError(runErr, { route: "competitors/ads" });
    }

    // W3: start unconditionally. The old "heartbeat is fresh" short-circuit could
    // suppress the Fly start while the worker was already exiting, leaving the row
    // queued forever. This route keeps the wake synchronous because its result
    // decides the 503, but it no longer reads the heartbeat first (one less
    // round trip before the response).
    const wake = await wakeWorkerSafely({
      source: "competitors-ads",
      runId,
      wakeErrorWriter: async ({ message }) => {
        await supabase
          .from("scraper_runs")
          .update({ wake_error: message })
          .eq("id", runId)
          .eq("status", "queued");
      },
    });
    const wakeHealthy = Boolean(wake.started)
      || wake.reason === "a worker wake is already in progress";

    if (!wakeHealthy) {
      await supabase.from("scraper_runs").update({
        status: "error",
        error_msg: "worker unavailable",
        finished_at: new Date().toISOString(),
      }).eq("id", runId).eq("status", "queued");
      return NextResponse.json({
        error: "The ad scan could not start because the worker is unavailable. Please try again in a minute.",
        runId: null,
        status: "error",
      }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      runId,
      message: "Competitor ad intelligence scan queued for background worker.",
      status: "QUEUED",
      wake: {
        started: Boolean(wake.started),
        provider: wake.provider || null,
        reason: wake.reason || null,
      },
    });
  } catch (err) {
    return internalError(err, { route: "competitors/ads" });
  }
}
