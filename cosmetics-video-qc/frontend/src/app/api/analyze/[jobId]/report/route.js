import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import {
  FORECAST_PLATFORMS,
  canonicalRunPlatform,
  findAutomatedPredictionRunsByJobId,
} from "@/lib/predictionRunLookup";
import { loadVersionChain } from "@/lib/videoVersions";
import { attachIssueImages, mapRecheck, recheckImageJobIds, mapFindingRow, mapAudioLoudness, mapAudioTruePeak, mapVoiceMusic, extractReportWarnings, mapVideoEvents, mapRunAudit, mapCtaVerdict, mapQuality, mapAiSuggestions, mapPresenters } from "@/lib/reportMapping";

export const dynamic = "force-dynamic";

// Versions and comparison are extras: a failure here never hides the report itself.
async function loadVersions(supabase, jobId) {
  try {
    const chain = await loadVersionChain(supabase, jobId);
    if (!chain) return [];
    return chain.versions.map(({ version, jobId: id, verdict, createdAt }) => ({
      version, jobId: id, verdict, createdAt,
    }));
  } catch (error) {
    console.warn(`[analyze/report] versions not available: ${error.message}`);
    return [];
  }
}

async function loadEarlierImages(supabase, jobIds) {
  if (jobIds.length === 0) return {};
  const { data, error } = await supabase
    .from("reports")
    .select("job_id, images:full_report_json->artifacts->issue_images")
    .in("job_id", jobIds);
  if (error) {
    console.warn(`[analyze/report] earlier pictures not available: ${error.code || "unknown"}`);
    return {};
  }
  return Object.fromEntries((data || []).map((row) => [row.job_id, row.images]));
}

export async function GET(request, { params }) {
  try {
    const { jobId } = await params;
    if (!isUuid(jobId)) {
      return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
    }

    const supabase = getServerSupabase();

    const { data: job, error: jobErr } = await supabase
      .from("analysis_jobs")
      .select("id, video_id, status, error_message")
      .eq("id", jobId)
      .single();

    if (jobErr || !job) {
      if (jobErr) return internalError(jobErr, { route: "analyze/[jobId]/report" });
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    if (job.status !== "completed") {
      return NextResponse.json(
        {
          error: `Job is not completed yet (status: ${job.status})`,
          status: job.status,
          jobId: job.id,
        },
        { status: 400 }
      );
    }

    const { data: video } = await supabase
      .from("videos")
      .select("filename")
      .eq("id", job.video_id)
      .single();

    const { data: reports, error: reportErr } = await supabase
      .from("reports")
      .select("*")
      .eq("job_id", jobId)
      .order("created_at", { ascending: false });

    if (reportErr) {
      return internalError(reportErr, { route: "analyze/[jobId]/report" });
    }

    const primaryReport = (reports && reports.length > 0) ? reports[0] : null;
    const fullJson = primaryReport?.full_report_json || {};
    const artifacts = fullJson.artifacts || {};
    const innerReport = artifacts.report || {};
    const innerQc = artifacts.findings || {};
    const prediction = artifacts.prediction || null;
    const intel = artifacts.intelligence || {};
    const audio = artifacts.audio || {};
    const classification =
      artifacts.classification ||
      innerReport.classification ||
      innerQc.classification ||
      {};

    const { data: findingsRows, error: findingsErr } = await supabase
      .from("findings")
      .select("*")
      .eq("job_id", jobId)
      .order("created_at", { ascending: true });

    if (findingsErr) {
      // Fall back to the stored report JSON, but leave a trace instead of hiding it.
      console.error("[analyze/report] findings query failed:", findingsErr.code || "unknown");
    }

    let findings = [];
    if (findingsRows && findingsRows.length > 0) {
      findings = findingsRows.map(mapFindingRow);
    } else {
      const items = innerQc.items || innerQc.findings || [];
      findings = items.map(mapFindingRow);
    }
    findings = attachIssueImages(findings, innerQc.items || innerQc.findings, artifacts.issue_images);

    const mustFixCount =
      primaryReport?.must_fix_count ??
      innerQc.must_fix_count ??
      findings.filter((f) => f.severity === "MUST_FIX").length;

    const recommendedCount =
      primaryReport?.recommended_count ??
      innerQc.recommended_count ??
      findings.filter((f) => f.severity === "RECOMMENDED").length;

    const strategicCount =
      primaryReport?.strategic_count ??
      innerQc.strategic_count ??
      findings.filter((f) => f.severity === "STRATEGIC").length;

    const verdict =
      primaryReport?.verdict ||
      innerReport.verdict ||
      innerQc.verdict ||
      (mustFixCount > 0 ? "NEEDS_FIXES" : "READY");

    const predictionStatus =
      primaryReport?.prediction_status ||
      artifacts.prediction_status ||
      (mustFixCount > 0 ? "LOCKED_MUST_FIX" : "UNLOCKED");

    // Query all automated prediction_runs and content_features for this job
    const { data: predRunRows } = await findAutomatedPredictionRunsByJobId(supabase, jobId);
    const runsByPlatform = new Map();
    const runsById = new Map();
    for (const row of predRunRows || []) {
      if (row?.id) runsById.set(row.id, row);
      const key = canonicalRunPlatform(row?.platform);
      if (key && !runsByPlatform.has(key)) {
        runsByPlatform.set(key, row);
      }
    }

    const { data: contentFeaturesRow } = await supabase
      .from("content_features")
      .select("*")
      .eq("post_type", "analyzed_video")
      .eq("post_id", job.video_id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const actualsByRunId = new Map();
    for (const row of predRunRows || []) {
      if (!row?.id) continue;
      const { data: actuals } = await supabase
        .from("prediction_actuals")
        .select("*")
        .eq("prediction_run_id", row.id)
        .eq("link_generation", Number(row.link_generation ?? 0))
        .order("recorded_at", { ascending: true });
      actualsByRunId.set(row.id, actuals || []);
    }

    const rawContentType = classification.content_type || null;
    const rawProductCategory = classification.product_category || null;
    const rawPredictions = artifacts.predictions && typeof artifacts.predictions === "object"
      ? artifacts.predictions
      : null;

    const buildPlatformPrediction = (prediction, fallbackPlatform) => {
      if (!prediction) return null;
      const plat = canonicalRunPlatform(prediction.platform || fallbackPlatform) || fallbackPlatform;
      const runRow = (prediction.prediction_run_id && runsById.get(prediction.prediction_run_id))
        || runsByPlatform.get(plat)
        || null;

      let spreadMult = runRow?.presenter_spread_multiplier ?? prediction.presenter_spread_multiplier;
      let isNewPresenter = runRow?.is_new_presenter ?? prediction.is_new_presenter;
      let isLegacyFallback = false;

      if (spreadMult === null || spreadMult === undefined) {
        const presenterApplied = Boolean(runRow?.presenter_adjustment_applied);
        const clusterId = contentFeaturesRow?.presenter_cluster_id;
        if (!presenterApplied) {
          isNewPresenter = false;
          spreadMult = 1.0;
          isLegacyFallback = true;
        } else if (clusterId) {
          isNewPresenter = false;
          spreadMult = 0.8;
          isLegacyFallback = true;
        } else {
          isNewPresenter = true;
          spreadMult = 1.45;
          isLegacyFallback = true;
        }
      }

      const calFactor = Number(runRow?.calibration_factor ?? prediction.calibration_factor ?? 1.0);
      const predictionInsufficient =
        String(prediction.status || "").toLowerCase() === "insufficient_data"
        || String(prediction.status || "").toLowerCase() === "error";

      return {
        id: runRow?.id || null,
        platform: plat,
        contentType: rawContentType || prediction.content_type || null,
        productCategory: rawProductCategory || prediction.product_category || null,
        p25: predictionInsufficient ? null : prediction.p25,
        p50: predictionInsufficient ? null : prediction.p50,
        p75: predictionInsufficient ? null : prediction.p75,
        confidence:
          predictionInsufficient
            ? null
            : prediction.confidence !== undefined && prediction.confidence !== null
              ? Math.round(
                  prediction.confidence <= 1
                    ? prediction.confidence * 100
                    : prediction.confidence
                )
              : null,
        status: prediction.status || "ok",
        reason: prediction.reason || null,
        ownMatchTier: prediction.own_match_tier || null,
        competitorMatchTier: prediction.competitor_match_tier || null,
        ownPoolSize: Number(prediction.own_pool_size ?? 0),
        competitorPoolSize: Number(prediction.competitor_pool_size ?? 0),
        selectedPool: prediction.selected_pool || null,
        selectedPoolSize: Number(prediction.selected_pool_size ?? 0),
        minSample: Number(prediction.min_sample ?? 10),
        calibrationFactor: calFactor,
        benchmarkOwn: predictionInsufficient
          ? null
          : (runRow?.benchmark_own ?? prediction.benchmark_own) != null
            ? Number(runRow?.benchmark_own ?? prediction.benchmark_own)
            : null,
        benchmarkCompetitor: predictionInsufficient
          ? null
          : (runRow?.benchmark_competitor ?? prediction.benchmark_competitor) != null
            ? Number(runRow?.benchmark_competitor ?? prediction.benchmark_competitor)
            : null,
        presenterClusterId: prediction.presenter_cluster_id || contentFeaturesRow?.presenter_cluster_id || intel.presenter_cluster || null,
        presenterSpreadMultiplier: Number(spreadMult),
        isNewPresenter: Boolean(isNewPresenter),
        isLegacyFallback,
        noveltyScore: (intel.novelty_score ?? prediction.novelty_score) != null
          ? Number(intel.novelty_score ?? prediction.novelty_score)
          : null,
        noveltyRisk: prediction.novelty_risk || null,
        timingScore: Number(prediction.timing_score || 1.0),
        timingNote: prediction.timing_note || "",
        narrative: prediction.narrative_summary,
        // Step 6: the measured window, so the panel never invents a slot.
        timingFit: prediction.timing_fit || null,
        positiveSignals: prediction.key_positive_signals || [],
        negativeSignals: prediction.key_negative_signals || [],
        publishedPostUrl: runRow?.published_post_url || null,
        publishedPlatformPostId: runRow?.published_platform_post_id || null,
        postLinkedAt: runRow?.post_linked_at || null,
        actualCheckpoints: runRow?.id ? (actualsByRunId.get(runRow.id) || []) : [],
      };
    };

    let predictions = null;
    let primaryPrediction = null;
    if (rawPredictions) {
      predictions = {};
      for (const plat of FORECAST_PLATFORMS) {
        predictions[plat] = buildPlatformPrediction(rawPredictions[plat] || null, plat);
      }
      primaryPrediction = predictions.tiktok || predictions.instagram || predictions.facebook || predictions.youtube || null;
    } else if (prediction) {
      const legacyPlatform = canonicalRunPlatform(
        prediction.platform || (predRunRows && predRunRows[0]?.platform),
      ) || "instagram";
      primaryPrediction = buildPlatformPrediction(prediction, legacyPlatform);
      predictions = {};
      for (const plat of FORECAST_PLATFORMS) {
        predictions[plat] = plat === legacyPlatform ? primaryPrediction : null;
      }
    }

    const [versions, earlierImages] = await Promise.all([
      loadVersions(supabase, jobId),
      loadEarlierImages(supabase, recheckImageJobIds(artifacts.recheck).filter(isUuid)),
    ]);

    return NextResponse.json({
      success: true,
      jobId,
      // Every saved version of this video, oldest first (one entry when never re-checked).
      versions,
      recheck: mapRecheck(artifacts.recheck, artifacts.issue_images, earlierImages),
      videoId: job.video_id,
      filename: video?.filename || "video.mp4",
      verdict: String(verdict).toUpperCase(),
      status: String(primaryReport?.status || innerReport.status || "completed").toLowerCase(),
      predictionStatus,
      mustFixCount,
      recommendedCount,
      strategicCount,
      findings,
      classification: {
        contentType: rawContentType,
        productCategory: rawProductCategory,
        confidence:
          classification.confidence !== undefined && classification.confidence !== null
            ? Math.round(
                classification.confidence <= 1
                  ? classification.confidence * 100
                  : classification.confidence
              )
            : null,
        reasoning: classification.reasoning || "",
        needsManualReview: classification.needs_manual_review || false,
      },
      prediction: primaryPrediction,
      predictions,
      intelligence: {
        noveltyScore: intel.novelty_score != null ? Number(intel.novelty_score) : null,
        presenterCluster: intel.presenter_cluster || null,
      },
      audioLoudness: mapAudioLoudness(audio),
      // P5 ISSUES fix: measured true peak, shown in the details only (not an issue).
      audioTruePeak: mapAudioTruePeak(audio),
      // Voice vs music from separated audio; null unless it was really measured.
      audioVoiceMusic: mapVoiceMusic(audio),
      videoEvents: mapVideoEvents(innerReport.video_events || artifacts.events?.video_events || []),
      // P3.3 B2: one reconciled CTA verdict (A4) and the saved audit trail (A8).
      ctaVerdict: mapCtaVerdict(artifacts.cta_verdict || innerReport.cta_verdict),
      runAudit: mapRunAudit(artifacts.audit || innerReport.audit),
      // RUN 4 / Step 5: the real per-check state (measured / unavailable / disabled)
      // so the "N checks did not run" line counts checks, not stages.
      checks: innerQc.checks && typeof innerQc.checks === "object" ? innerQc.checks : {},
      // Step 5: an explicitly skipped or degraded stage reads its own state.
      videoEventsStatus: String(
        (artifacts.events && artifacts.events.status)
        || (artifacts.events && artifacts.events.video_events_degraded ? "degraded" : "ok"),
      ).toLowerCase(),
      videoEventsSkipReason: (artifacts.events && artifacts.events.skip_reason) || null,
      // P3.4: the deterministic technical-quality card (null -> "Not measured").
      quality: mapQuality(artifacts.quality),
      // V1: "off" makes the report say that only measured checks create issues.
      qcAiFindings: artifacts.qc_ai_findings === "on" || artifacts.qc_ai_findings === "off"
        ? artifacts.qc_ai_findings
        : null,
      // AI suggestions are AI-written and NOT measured: kept out of findings,
      // counts, verdict and the prediction lock.
      aiSuggestions: mapAiSuggestions(artifacts.ai_suggestions),
      presenters: mapPresenters(artifacts.presenters),
      warnings: extractReportWarnings(fullJson),
      summary:
        primaryReport?.executive_summary ||
        innerReport.summary ||
        "Analysis successfully processed across all agents.",
    });
  } catch (err) {
    return internalError(err, { route: "analyze/jobId/report" });
  }
}
