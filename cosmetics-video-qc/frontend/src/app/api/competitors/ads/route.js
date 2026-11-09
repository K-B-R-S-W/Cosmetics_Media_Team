import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { adPreview, buildAdDetails } from "@/lib/adDetails";
import { isStorageConfigured, presignGet } from "@/lib/s3Server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Which capture each ad row belongs to, and which capture is the LATEST for each
 * competitor (P4.1 A2 follow-up).
 *
 * `competitor_ad_snapshots` is the only table that records "this ad was kept in this
 * capture", so the latest capture per competitor comes from there. A competitor with
 * no snapshot rows at all is absent from both maps, and the caller then shows its ads
 * unchanged (older data is history, not something to hide).
 */
async function latestCaptureIndex(supabase, rows) {
  const latestCaptureByAd = new Map();
  const captureByCompetitor = new Map();
  const adIds = rows.map((row) => row.id).filter(Boolean);
  if (!adIds.length) return { latestCaptureByAd, captureByCompetitor };

  const { data: snapshots, error } = await supabase
    .from("competitor_ad_snapshots")
    .select("ad_id,capture_id,captured_at,ads_per_competitor")
    .in("ad_id", adIds)
    .order("captured_at", { ascending: false });
  if (error) {
    // History is a nice-to-have: without it, show the rows rather than fail the page.
    return { latestCaptureByAd, captureByCompetitor };
  }

  const nameByAdId = new Map(rows.map((row) => [String(row.id), String(row.competitor_name || "")]));
  const newest = new Map(); // competitor -> { captureId, capturedAt, adsPerCompetitor }
  for (const snapshot of snapshots || []) {
    const competitor = nameByAdId.get(String(snapshot.ad_id));
    if (competitor === undefined) continue;
    const capturedAt = String(snapshot.captured_at || "");
    const current = newest.get(competitor);
    if (!current || capturedAt > current.capturedAt) {
      newest.set(competitor, {
        captureId: snapshot.capture_id,
        capturedAt,
        adsPerCompetitor: snapshot.ads_per_competitor ?? null,
      });
    }
  }
  for (const [competitor, entry] of newest) captureByCompetitor.set(competitor, entry);
  for (const snapshot of snapshots || []) {
    const competitor = nameByAdId.get(String(snapshot.ad_id));
    const entry = competitor === undefined ? null : newest.get(competitor);
    if (entry && snapshot.capture_id === entry.captureId) {
      latestCaptureByAd.set(String(snapshot.ad_id), entry);
    }
  }
  return { latestCaptureByAd, captureByCompetitor };
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = (searchParams.get("platform") || "all").toLowerCase();
    const status = (searchParams.get("status") || "all").toLowerCase();
    const competitor = searchParams.get("competitor");

    const supabase = getServerSupabase();

    const applyFilters = (builder) => {
      let filtered = builder;
      if (platform !== "all") {
        filtered = filtered.eq("platform", ["meta", "facebook", "instagram"].includes(platform) ? "meta" : platform);
      }
      if (status === "active") filtered = filtered.eq("is_active", true);
      else if (status === "inactive") filtered = filtered.eq("is_active", false);
      if (competitor && competitor.trim()) filtered = filtered.ilike("competitor_name", `%${competitor.trim()}%`);
      return filtered;
    };

    const countResult = await applyFilters(
      supabase.from("competitor_ads").select("id", { count: "exact", head: true })
    );
    if (countResult.error) throw new Error(`Failed to count competitor ads: ${countResult.error.message}`);

    let query = applyFilters(supabase
      .from("competitor_ads")
      .select("*"))
      .order("last_seen_at", { ascending: false })
      .order("captured_at", { ascending: false })
      .limit(300);

    const { data: rows, error } = await query;
    if (error) {
      throw new Error(`Failed to query competitor ads: ${error.message}`);
    }

    // P4.1 A2 follow-up: the view shows each competitor's LATEST capture, not every
    // ad ever stored. Older rows stay in the database as history.
    const allRows = rows || [];
    const { latestCaptureByAd, captureByCompetitor } = await latestCaptureIndex(supabase, allRows);
    const visibleRows = allRows.filter((row) => {
      const competitor = String(row.competitor_name || "");
      const entry = latestCaptureByAd.get(String(row.id));
      // A competitor with no snapshot rows at all (older data) still shows its ads:
      // nothing is known about its captures, so nothing is hidden.
      return entry !== undefined || !captureByCompetitor.has(competitor);
    });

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

    const ads = await Promise.all(visibleRows.map(async (r) => {
      // P4.1 A2: no defaulted format and a real "days running" (NULL when unknown).
      const start = r.start_date ? new Date(`${String(r.start_date).slice(0, 10)}T00:00:00Z`) : null;
      const end = r.end_date ? new Date(`${String(r.end_date).slice(0, 10)}T00:00:00Z`) : null;
      const until = end && end.getTime() < Date.now() ? end : new Date();
      const daysRunning = start && !Number.isNaN(start.getTime())
        ? Math.max(0, Math.round((until.getTime() - start.getTime()) / 86400000))
        : null;
      const capture = latestCaptureByAd.get(String(r.id))
        || captureByCompetitor.get(String(r.competitor_name || ""))
        || null;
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
        platform: r.platform,
        adArchiveId: r.ad_archive_id,
        source: r.source,
        adText: r.ad_text || "",
        adFormat: r.ad_format || null,
        ctaText: r.cta_text || null,
        publisherPlatforms: r.publisher_platforms || [],
        isActive: r.is_active !== false,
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
            isActive: r.is_active !== false,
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

    return NextResponse.json({
      // The badge counts what is actually shown (the latest captures), not history.
      totalAds: ads.length,
      totalStored: countResult.count || 0,
      platforms: [...new Set(ads.map((ad) => ad.platform))].sort(),
      ads,
    });
  } catch (err) {
    return NextResponse.json(
      {
        totalAds: 0,
        ads: [],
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
      run_type: "competitor_ads",
      source: "frontend_manual_trigger",
      status: "queued",
      started_at: new Date().toISOString(),
    });

    if (runErr) {
      return NextResponse.json({ error: `Failed to queue ad scraper: ${runErr.message}` }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Competitor ad intelligence scan queued for background worker.",
      status: "QUEUED",
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
