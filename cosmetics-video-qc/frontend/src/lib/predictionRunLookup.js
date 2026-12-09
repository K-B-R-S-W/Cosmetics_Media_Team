export const AUTOMATED_QC_RUN_TYPE = "automated_post_qc";
export const FORECAST_PLATFORMS = ["tiktok", "instagram", "facebook", "youtube"];

export function canonicalRunPlatform(platform) {
  const raw = String(platform || "").trim().toLowerCase();
  if (!raw) return null;
  if (raw === "tiktok" || raw === "tt") return "tiktok";
  if (raw === "instagram" || raw === "ig" || raw === "instagram_reels" || raw === "instagram_reel") {
    return "instagram";
  }
  if (raw === "facebook" || raw === "fb" || raw === "facebook_reels" || raw === "facebook_reel") {
    return "facebook";
  }
  if (raw === "youtube" || raw === "yt" || raw === "youtube_shorts" || raw === "youtube_short") {
    return "youtube";
  }
  return raw;
}

export async function findAutomatedPredictionRunsByJobId(supabase, jobId, select = "*") {
  if (!jobId) {
    return { data: [], error: null };
  }
  const { data, error } = await supabase
    .from("prediction_runs")
    .select(select)
    .eq("job_id", jobId)
    .eq("run_type", AUTOMATED_QC_RUN_TYPE)
    .order("created_at", { ascending: false });
  if (error) {
    return { data: [], error };
  }
  return { data: Array.isArray(data) ? data : [], error: null };
}

export async function findAutomatedPredictionRunByJobId(
  supabase,
  jobId,
  select = "*",
  platform = null,
) {
  if (!jobId) {
    return { data: null, error: null };
  }
  const wanted = canonicalRunPlatform(platform);
  if (wanted) {
    const { data: rows, error } = await findAutomatedPredictionRunsByJobId(supabase, jobId, select);
    if (error) return { data: null, error };
    const matched = rows.filter((row) => canonicalRunPlatform(row?.platform) === wanted);
    return { data: matched[0] || null, error: null };
  }

  const { data: rows, error } = await findAutomatedPredictionRunsByJobId(supabase, jobId, select);
  if (error) return { data: null, error };
  if (rows.length === 0) return { data: null, error: null };
  const platforms = new Set(rows.map((row) => canonicalRunPlatform(row?.platform)).filter(Boolean));
  if (rows.length > 1 && platforms.size > 1) {
    return {
      data: null,
      error: {
        code: "AMBIGUOUS_PREDICTION_RUN",
        message: "Multiple platform prediction runs exist for this job; specify predictionRunId or platform.",
      },
    };
  }
  return { data: rows[0] || null, error: null };
}

export async function resolvePredictionRun(
  supabase,
  { predictionRunId = null, jobId = null, platform = null, select = "*" } = {},
) {
  if (predictionRunId) {
    return supabase
      .from("prediction_runs")
      .select(select)
      .eq("id", predictionRunId)
      .maybeSingle();
  }
  if (jobId) {
    return findAutomatedPredictionRunByJobId(supabase, jobId, select, platform);
  }
  return { data: null, error: null };
}
