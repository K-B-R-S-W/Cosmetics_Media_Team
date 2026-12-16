import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { isUuid } from "@/lib/ids";
import { BRAND } from "@/lib/brand";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  BUILTIN_PRESENTER_OPTIONS,
  MIN_TIMING_SAMPLE,
  WHAT_IF_MIN_SAMPLE,
  buildAssumptions,
  fetchCalibrationFactor,
  fetchComparablePools,
  formatPresenterApplied,
  getTopTimingWindows,
  isSmallSample,
  mapTalentToSignature,
  normalizePlatform,
  predictPerformance,
  WhatIfSimulator,
} from "@/lib/whatIfEngine";

export const dynamic = "force-dynamic";

const PLATFORM_LABELS = {
  tiktok: "TikTok",
  instagram: "Instagram Reels",
  youtube: "YouTube Shorts",
  facebook: "Facebook Reels",
};

const STORED_FORMAT_OPTIONS = [
  { id: "product", label: "Product showcase" },
  { id: "educational", label: "Educational" },
  { id: "testimonial", label: "Testimonial" },
  { id: "trend", label: "Trend" },
];

const ORIGINAL_PRODUCT_CATEGORIES = [
  { id: "skincare", label: "Skincare" },
  { id: "haircare", label: "Haircare" },
  { id: "makeup", label: "Makeup" },
  { id: "fragrance", label: "Fragrance" },
  { id: "bodycare", label: "Bodycare" },
];
const DEFAULT_PRODUCT_CATEGORY = BRAND.isDefault ? "skincare" : "general";

/** Another company's categories come from the company_profile row in its own database. */
async function loadProductCategories(supabase) {
  if (BRAND.isDefault) return ORIGINAL_PRODUCT_CATEGORIES;
  let rows = [];
  try {
    const { data } = await supabase
      .from("settings")
      .select("value")
      .eq("key", "company_profile")
      .maybeSingle();
    rows = Array.isArray(data?.value?.categories) ? data.value.categories : [];
  } catch {
    rows = [];
  }
  const categories = rows
    .filter((row) => String(row?.key || "").trim())
    .map((row) => ({ id: String(row.key), label: String(row.label || row.key) }));
  return categories.length ? categories : [{ id: "general", label: "General" }];
}

async function fetchQualifyingFormats(supabase, platform, productCategory) {
  const normPlat = normalizePlatform(platform);
  const pCat = String(productCategory || "").trim().toLowerCase();
  const counts = Object.fromEntries(STORED_FORMAT_OPTIONS.map((f) => [f.id, 0]));
  try {
    const buildQuery = (table) => {
      let q = supabase.from(table).select("content_type").eq("platform", normPlat).gt("views", 0).limit(1000);
      if (pCat) q = q.eq("product_category", pCat);
      return q;
    };
    const [ownRes, compRes] = await Promise.all([buildQuery("own_posts"), buildQuery("competitor_posts")]);
    for (const row of [...(ownRes?.data || []), ...(compRes?.data || [])]) {
      const ct = String(row?.content_type || "").trim().toLowerCase();
      if (ct in counts) counts[ct] += 1;
    }
  } catch {
    return STORED_FORMAT_OPTIONS.slice(0, 1);
  }
  return STORED_FORMAT_OPTIONS
    .filter((f) => counts[f.id] >= WHAT_IF_MIN_SAMPLE)
    .map((f) => ({ ...f, count: counts[f.id] }));
}

function extractPresenterId(input) {
  if (typeof input === "string") return input.trim();
  if (input && typeof input === "object" && typeof input.id === "string") {
    return input.id.trim();
  }
  return "";
}

async function resolvePresenterOnServer(supabase, input) {
  const id = extractPresenterId(input);
  if (!id) {
    return { ok: false, status: 400, error: "invalid_presenter_id" };
  }
  if (id === "NEW_TALENT") {
    const signature = mapTalentToSignature({ id: "NEW_TALENT" });
    return { ok: true, id: "NEW_TALENT", signature, applied: formatPresenterApplied(signature, "NEW_TALENT") };
  }
  if (id === "VOICEOVER") {
    const signature = mapTalentToSignature({ id: "VOICEOVER" });
    return { ok: true, id: "VOICEOVER", signature, applied: formatPresenterApplied(signature, "VOICEOVER") };
  }
  if (!isUuid(id)) {
    return { ok: false, status: 400, error: "invalid_presenter_id" };
  }
  const { data: row, error } = await supabase
    .from("presenter_clusters")
    .select("id, cluster_label, sample_count, avg_views")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    if (error.code === "22P02") {
      return { ok: false, status: 400, error: "invalid_presenter_id" };
    }
    return { ok: false, status: 500, dbError: error };
  }
  if (!row) {
    return { ok: false, status: 400, error: "invalid_presenter_id" };
  }
  const signature = mapTalentToSignature(row);
  return { ok: true, id: row.id, signature, applied: formatPresenterApplied(signature, row.id) };
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const platform = normalizePlatform(searchParams.get("platform") || "instagram");
    const contentType = searchParams.get("contentType") || "product";
    const productCategory = searchParams.get("productCategory") || DEFAULT_PRODUCT_CATEGORY;

    const supabase = getServerSupabase();
    const { data: clusters } = await supabase
      .from("presenter_clusters")
      .select("id, cluster_label, sample_count, avg_views")
      .order("sample_count", { ascending: false })
      .limit(20);

    const talentOptions = BUILTIN_PRESENTER_OPTIONS.map((opt) => ({ ...opt }));
    for (const c of clusters || []) {
      talentOptions.push({
        id: c.id,
        label: `${c.cluster_label || "Talent " + c.id.slice(0, 6)} (${Number(c.avg_views || 0).toLocaleString()} avg views)`,
        cluster_label: c.cluster_label,
        is_new_presenter: false,
        confidence_spread_multiplier: 0.8,
        avg_views: c.avg_views,
        sample_count: c.sample_count,
        source: "assumption",
      });
    }

    const [timingWindows, qualifyingFormats] = await Promise.all([
      getTopTimingWindows(supabase, platform, contentType, 5),
      fetchQualifyingFormats(supabase, platform, productCategory),
    ]);
    const contentTypes = qualifyingFormats.length > 0
      ? qualifyingFormats
      : STORED_FORMAT_OPTIONS.filter((f) => f.id === String(contentType || "product").toLowerCase());
    const formatNote = qualifyingFormats.length === 1
      ? `Only ${qualifyingFormats[0].label} has at least ${WHAT_IF_MIN_SAMPLE} real posts for this platform and category.`
      : qualifyingFormats.length === 0
        ? `No stored format has at least ${WHAT_IF_MIN_SAMPLE} real posts for this platform and category.`
        : null;
    return NextResponse.json({
      success: true,
      platform,
      contentType,
      productCategory,
      talentOptions,
      timingWindows,
      timingNote: timingWindows.length
        ? null
        : `No day/hour bucket has at least ${MIN_TIMING_SAMPLE} real posts for this platform and format.`,
      formatNote,
      minSample: WHAT_IF_MIN_SAMPLE,
      minTimingSample: MIN_TIMING_SAMPLE,
      platforms: Object.entries(PLATFORM_LABELS).map(([id, label]) => ({ id, label })),
      contentTypes: contentTypes.length > 0 ? contentTypes : STORED_FORMAT_OPTIONS.slice(0, 1),
      productCategories: await loadProductCategories(supabase),
    });
  } catch (err) {
    return internalError(err, { route: "what-if" });
  }
}

function baselineFromPools({ basePools, baseForecast, platform, contentType, productCategory, assumptions }) {
  const enough = Boolean(basePools?.enough && baseForecast);
  if (!enough) {
    return {
      baseline: {
        dataStatus: "not_enough_data",
        reason: basePools?.reason || "Not enough real posts to forecast this platform, category and format.",
        platform,
        contentType,
        productCategory,
        ownMatchTier: basePools?.own_match_tier || "no_data",
        competitorMatchTier: basePools?.competitor_match_tier || "no_data",
        ownPoolSize: basePools?.own_pool_size || 0,
        competitorPoolSize: basePools?.competitor_pool_size || 0,
        selectedPoolSize: basePools?.selected_pool_size || 0,
        minSample: WHAT_IF_MIN_SAMPLE,
        smallSample: true,
      },
      assumptions,
    };
  }
  return {
    baseline: {
      dataStatus: "ok",
      platform: baseForecast.platform,
      contentType,
      productCategory,
      p25: baseForecast.p25_views,
      p50: baseForecast.p50_views,
      p75: baseForecast.p75_views,
      confidence: Math.round(baseForecast.confidence_score * 100),
      benchmarkOwn: baseForecast.benchmark_own,
      benchmarkCompetitor: baseForecast.benchmark_competitor,
      noveltyRisk: baseForecast.novelty_risk,
      narrative: baseForecast.narrative_summary,
      ownMatchTier: basePools.own_match_tier,
      competitorMatchTier: basePools.competitor_match_tier,
      ownPoolSize: basePools.own_pool_size || 0,
      competitorPoolSize: basePools.competitor_pool_size || 0,
      selectedPool: baseForecast.selected_pool,
      selectedPoolSize: baseForecast.selected_pool_size,
      minSample: WHAT_IF_MIN_SAMPLE,
      smallSample: isSmallSample({
        ownMatchTier: basePools.own_match_tier,
        competitorMatchTier: basePools.competitor_match_tier,
        ownPoolSize: basePools.own_pool_size,
        competitorPoolSize: basePools.competitor_pool_size,
        selectedPoolSize: baseForecast.selected_pool_size,
      }),
      sampleLabel: `Based on ${baseForecast.selected_pool_size} real ${platform} posts (${basePools.competitor_match_tier === "platform_only" ? "platform-wide pool" : basePools.competitor_match_tier === "content_type" ? "format pool" : "category + format pool"}).`,
    },
    assumptions,
  };
}

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      mode = "pre_production",
      jobId = null,
      videoId = null,
      platform = "instagram",
      contentType = "product",
      productCategory = DEFAULT_PRODUCT_CATEGORY,
      presenterSignature = null,
      noveltyRisk = "LOW",
      noveltyScore = 85.0,
      timingScore = 1.0,
      calibrationFactor = null,
      customScenarios = null,
      saveScenario = false,
      scenarioToSave = null,
    } = body;

    const supabase = getServerSupabase();
    const resolvedPresenter = await resolvePresenterOnServer(supabase, presenterSignature);
    if (!resolvedPresenter.ok) {
      if (resolvedPresenter.status === 500) {
        return internalError(resolvedPresenter.dbError, { route: "what-if" });
      }
      return NextResponse.json({ error: resolvedPresenter.error }, { status: 400 });
    }
    const activePresenter = resolvedPresenter.signature;
    const presenterApplied = resolvedPresenter.applied;

    const normPlat = normalizePlatform(platform);
    const basePools = await fetchComparablePools(supabase, normPlat, contentType, productCategory);
    const baseSelected = basePools.enough;
    const assumptions = buildAssumptions();

    const baseCalFactor = calibrationFactor !== null && calibrationFactor !== undefined
      ? Number(calibrationFactor)
      : await fetchCalibrationFactor({ supabase, platform: normPlat, contentType, productCategory });

    if (!baseSelected) {
      const { baseline } = baselineFromPools({
        basePools,
        baseForecast: null,
        platform: normPlat,
        contentType,
        productCategory,
        assumptions,
      });
      return NextResponse.json({
        success: true,
        mode,
        baseline,
        presenter_applied: presenterApplied,
        scenarios: [],
        assumptions,
        savedRunId: null,
      });
    }

    const baseForecast = predictPerformance({
      platform: normPlat,
      productCategory,
      ownPostViews: basePools.own_post_views,
      competitorPostViews: basePools.competitor_post_views,
      noveltyRisk,
      noveltyScore,
      presenterSignature: activePresenter,
      timingScore: Number(timingScore) || 1.0,
      calibrationFactor: baseCalFactor,
      qcPassed: true,
    });
    const simulator = new WhatIfSimulator(baseForecast, basePools);
    const scenarios = [];

    if (customScenarios && Array.isArray(customScenarios) && customScenarios.length > 0) {
      for (const cs of customScenarios) {
        if (cs.type === "presenter") {
          const resolvedSwap = await resolvePresenterOnServer(supabase, cs.talent);
          if (!resolvedSwap.ok) {
            if (resolvedSwap.status === 500) {
              return internalError(resolvedSwap.dbError, { route: "what-if" });
            }
            return NextResponse.json({ error: resolvedSwap.error }, { status: 400 });
          }
          assumptions.push(simulator.simulatePresenterSwap(resolvedSwap.signature));
        } else if (cs.type === "hook") {
          assumptions.push(simulator.simulateHookVariant(cs.noveltyRisk || "LOW"));
        } else if (cs.type === "timing") {
          const windows = await getTopTimingWindows(supabase, normPlat, contentType, 10);
          const bucket = windows.find((item) => item.bucket === cs.bucket) || null;
          scenarios.push(simulator.simulateTimingShift(
            bucket ? bucket.timing_score : null,
            bucket ? bucket.bucket : (cs.label || "Time bucket"),
            { sampleSize: bucket ? bucket.sample_size : 0 },
          ));
        } else if (cs.type === "platform") {
          const targetPools = await fetchComparablePools(supabase, cs.platform, contentType, productCategory);
          const targetCal = await fetchCalibrationFactor({ supabase, platform: cs.platform, contentType, productCategory });
          scenarios.push(simulator.simulatePlatformShift(cs.platform, targetPools, targetCal));
        } else if (cs.type === "format") {
          const targetPools = await fetchComparablePools(supabase, normPlat, cs.contentType, productCategory, { strictContentType: true });
          const targetCal = await fetchCalibrationFactor({ supabase, platform: normPlat, contentType: cs.contentType, productCategory });
          scenarios.push(simulator.simulateFormatShift(cs.contentType, targetPools, targetCal));
        }
      }
    } else {
      for (const targetPlatform of ["tiktok", "instagram", "youtube", "facebook"]) {
        if (normalizePlatform(targetPlatform) === normPlat) continue;
        const targetPools = await fetchComparablePools(supabase, targetPlatform, contentType, productCategory);
        const targetCal = await fetchCalibrationFactor({ supabase, platform: targetPlatform, contentType, productCategory });
        scenarios.push(simulator.simulatePlatformShift(targetPlatform, targetPools, targetCal));
      }

      for (const format of STORED_FORMAT_OPTIONS.map((f) => f.id)) {
        if (format === contentType) continue;
        const targetPools = await fetchComparablePools(supabase, normPlat, format, productCategory, { strictContentType: true });
        const targetCal = await fetchCalibrationFactor({ supabase, platform: normPlat, contentType: format, productCategory });
        scenarios.push(simulator.simulateFormatShift(format, targetPools, targetCal));
      }

      const timingWindows = await getTopTimingWindows(supabase, normPlat, contentType, 1);
      const timingBucket = timingWindows[0] || null;
      scenarios.push(simulator.simulateTimingShift(
        timingBucket ? timingBucket.timing_score : null,
        timingBucket ? timingBucket.bucket : "Time bucket",
        { sampleSize: timingBucket ? timingBucket.sample_size : 0 },
      ));
    }

    let savedRunId = null;
    if (saveScenario && scenarioToSave && scenarioToSave.data_status === "ok") {
      const runType = mode === "pre_production" ? "what_if_preproduction" : "what_if_scenario";
      const p25 = scenarioToSave.p25_views ?? scenarioToSave.target_range?.p25;
      const p50 = scenarioToSave.p50_views ?? scenarioToSave.target_range?.p50;
      const p75 = scenarioToSave.p75_views ?? scenarioToSave.target_range?.p75;
      if ([p25, p50, p75].every((value) => Number.isFinite(Number(value)))) {
        const { data: insertRes, error: insertErr } = await supabase
          .from("prediction_runs")
          .insert({
            video_id: videoId || null,
            job_id: jobId || null,
            platform: normPlat,
            run_type: runType,
            scenario_name: scenarioToSave.scenario_name || "Counterfactual Scenario",
            scenario_params: {
              mode,
              variable_changed: scenarioToSave.variable_changed,
              old_val: scenarioToSave.old_val,
              new_val: scenarioToSave.new_val,
              delta_p50_pct: scenarioToSave.delta_p50_pct ?? null,
              delta_p50_views: scenarioToSave.delta_p50_views ?? null,
              delta_multiple: scenarioToSave.delta_multiple ?? null,
              presenter_id: presenterApplied.id,
              presenter_label: presenterApplied.label,
            },
            p25_views: Number(p25),
            p50_views: Number(p50),
            p75_views: Number(p75),
            calibration_factor: baseCalFactor,
            content_type: contentType,
            product_category: productCategory,
            timing_score: Number(timingScore) || 1.0,
            confidence_score: scenarioToSave.confidence_score ?? Math.round(baseForecast.confidence_score * 100) / 100,
            confidence_range_width: Math.abs(Number(p75) - Number(p25)),
            benchmark_own: baseForecast.benchmark_own,
            benchmark_competitor: baseForecast.benchmark_competitor,
            presenter_spread_multiplier: activePresenter.confidenceSpreadMultiplier,
            is_new_presenter: activePresenter.isNewPresenter,
            explanation_text: scenarioToSave.narrative,
            novelty_penalty_applied: Boolean(baseForecast.novelty_penalty_pct > 0),
            presenter_adjustment_applied: Boolean(activePresenter.confidenceSpreadMultiplier !== 1.0 || activePresenter.isNewPresenter),
          })
          .select("id")
          .single();
        if (!insertErr && insertRes) savedRunId = insertRes.id;
      }
    }

    const { baseline } = baselineFromPools({
      basePools,
      baseForecast,
      platform: normPlat,
      contentType,
      productCategory,
      assumptions,
    });

    return NextResponse.json({
      success: true,
      mode,
      baseline,
      presenter_applied: presenterApplied,
      scenarios,
      assumptions,
      savedRunId,
    });
  } catch (err) {
    return internalError(err, { route: "what-if" });
  }
}
