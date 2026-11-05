import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildAdDetails } from "@/lib/adDetails";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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
      .limit(60);

    const { data: rows, error } = await query;
    if (error) {
      throw new Error(`Failed to query competitor ads: ${error.message}`);
    }

    const ads = (rows || []).map((r) => {
      // P4.1 A2: no defaulted format and a real "days running" (NULL when unknown).
      const start = r.start_date ? new Date(`${String(r.start_date).slice(0, 10)}T00:00:00Z`) : null;
      const end = r.end_date ? new Date(`${String(r.end_date).slice(0, 10)}T00:00:00Z`) : null;
      const until = end && end.getTime() < Date.now() ? end : new Date();
      const daysRunning = start && !Number.isNaN(start.getTime())
        ? Math.max(0, Math.round((until.getTime() - start.getTime()) / 86400000))
        : null;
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
        // P4.1 A2 follow-up: every non-empty stored field, grouped for the expander.
        details: buildAdDetails(r.raw_json || {}, {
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
        }),
      };
    });

    return NextResponse.json({
      totalAds: countResult.count || 0,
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
