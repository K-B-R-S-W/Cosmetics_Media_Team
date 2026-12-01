/**
 * STEP 3: cancel a QUEUED Trends scan.
 *
 * Only a queued scan can be cancelled. Once the worker has adopted the row
 * (`status: running`) the actor call is in flight and the scan is bounded by the
 * worker's own short deadline; cancelling it here would leave a paid run whose
 * result nobody records. The page only offers Cancel while the scan is queued.
 *
 * Cancelling does two things: the trend_runs row becomes `cancelled`, and the
 * queued `scraper_runs` row pointing at it is closed too, so the worker never
 * claims work for a scan the team already stopped.
 */
import { RUNS_TABLE } from "./items.js";
import { closeTrendRunJobs } from "./queue.js";

export async function cancelQueuedTrendScan({ supabase, runId, user = null, now = new Date() }) {
  const id = String(runId || "").trim();
  if (!id) return { error: "missing_id" };

  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message || "Failed to load the scan");
  if (!data) return { error: "not_found" };
  if (String(data.status) !== "queued") return { error: "not_queued", status: data.status };

  const by = user?.email || user?.id || "a team member";
  const { data: updated, error: updateError } = await supabase
    .from(RUNS_TABLE)
    .update({
      status: "cancelled",
      finished_at: now.toISOString(),
      error_msg: `Cancelled by ${by}`,
    })
    .eq("id", id)
    .eq("status", "queued")
    .select("*");
  if (updateError) throw new Error(updateError.message || "Failed to cancel the scan");

  const run = (updated || [])[0] || null;
  if (!run) {
    // The worker adopted the row between the read and the update.
    return { error: "not_queued", status: "running" };
  }

  const jobsClosed = await closeTrendRunJobs(supabase, id, {
    message: "Cancelled before the worker claimed it",
    now,
  });
  return { run, jobsClosed };
}
