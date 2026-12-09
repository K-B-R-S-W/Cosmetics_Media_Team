import { errorPct } from "./errorPct.js";

function emptyBucket() {
  return { count: 0, sum_ape: 0, mape: null };
}

function finalizeBucket(group) {
  for (const key of Object.keys(group)) {
    const item = group[key];
    item.mape = item.count > 0 ? Math.round((item.sum_ape / item.count) * 10) / 10 : null;
  }
}

export function computeCalibrationSummary(actualRows, featureRows) {
  const featMap = new Map();
  for (const f of featureRows || []) {
    if (f.post_id) {
      featMap.set(String(f.post_id), f);
    }
  }

  const breakdown = {
    by_presenter_tier: {
      established: emptyBucket(),
      new_presenter: emptyBucket(),
    },
    by_novelty_risk: {
      LOW: emptyBucket(),
      MODERATE: emptyBucket(),
      HIGH: emptyBucket(),
    },
    by_format: {},
    by_timing_fit: {
      peak: emptyBucket(),
      baseline: emptyBucket(),
      off_peak: emptyBucket(),
    },
    by_platform: {},
  };

  let totalApe = 0;
  let totalSamples = 0;

  if (actualRows && actualRows.length > 0) {
    for (const row of actualRows) {
      const run = row.prediction_runs;
      if (!run || run.is_test) continue;
      if (row.status !== "on_time") continue;
      if (Number(row.link_generation ?? 0) !== Number(run.link_generation ?? 0)) continue;

      const actualViews = Number(row.actual_views || 0);
      const predictedP50 = Number(run.p50_views || 0);
      if (actualViews <= 0 || predictedP50 <= 0) continue;

      const ape = errorPct(actualViews, predictedP50);
      totalApe += ape;
      totalSamples += 1;

      const presKey = run.is_new_presenter ? "new_presenter" : "established";
      breakdown.by_presenter_tier[presKey].count += 1;
      breakdown.by_presenter_tier[presKey].sum_ape += ape;

      const feat = run.video_id ? featMap.get(String(run.video_id)) : null;
      let novKey = feat?.repetition_risk ? String(feat.repetition_risk).toUpperCase() : null;
      if (!novKey || !breakdown.by_novelty_risk[novKey]) {
        novKey = run.novelty_penalty_applied ? "MODERATE" : "LOW";
      }
      breakdown.by_novelty_risk[novKey].count += 1;
      breakdown.by_novelty_risk[novKey].sum_ape += ape;

      const fmtKey = run.content_type || feat?.features?.content_type || "product";
      if (!breakdown.by_format[fmtKey]) {
        breakdown.by_format[fmtKey] = emptyBucket();
      }
      breakdown.by_format[fmtKey].count += 1;
      breakdown.by_format[fmtKey].sum_ape += ape;

      const tScore = Number(run.timing_score || 1.0);
      let timingKey = "baseline";
      if (tScore > 1.05) timingKey = "peak";
      else if (tScore < 0.95) timingKey = "off_peak";

      breakdown.by_timing_fit[timingKey].count += 1;
      breakdown.by_timing_fit[timingKey].sum_ape += ape;

      const platKey = run.platform || "instagram";
      if (!breakdown.by_platform[platKey]) {
        breakdown.by_platform[platKey] = emptyBucket();
      }
      breakdown.by_platform[platKey].count += 1;
      breakdown.by_platform[platKey].sum_ape += ape;
    }
  }

  finalizeBucket(breakdown.by_presenter_tier);
  finalizeBucket(breakdown.by_novelty_risk);
  finalizeBucket(breakdown.by_format);
  finalizeBucket(breakdown.by_timing_fit);
  finalizeBucket(breakdown.by_platform);

  const overallMape = totalSamples > 0 ? Math.round((totalApe / totalSamples) * 10) / 10 : null;

  return { overallMape, totalSamples, breakdown };
}
