export const AUTOMATED_QC_RUN_TYPE = "automated_post_qc";

export async function findAutomatedPredictionRunByJobId(supabase, jobId, select = "*") {
  if (!jobId) {
    return { data: null, error: null };
  }
  return supabase
    .from("prediction_runs")
    .select(select)
    .eq("job_id", jobId)
    .eq("run_type", AUTOMATED_QC_RUN_TYPE)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
}

export async function resolvePredictionRun(
  supabase,
  { predictionRunId = null, jobId = null, select = "*" } = {},
) {
  if (predictionRunId) {
    return supabase
      .from("prediction_runs")
      .select(select)
      .eq("id", predictionRunId)
      .maybeSingle();
  }
  if (jobId) {
    return findAutomatedPredictionRunByJobId(supabase, jobId, select);
  }
  return { data: null, error: null };
}
