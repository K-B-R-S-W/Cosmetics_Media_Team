/**
 * STEP 3: cancel a Trends scan that cannot finish.
 *
 * A QUEUED scan can always be cancelled: nothing has been spent. A RUNNING scan
 * is normally refused (409) because the actor call is already in flight and
 * cancelling it would leave a paid run whose result nobody records. The one
 * exception is a run whose worker is gone - no live `scraper_runs` row behind
 * it, or a "running" link older than the 240 s Trends deadline plus margin. That
 * row is a leftover from a Machine stop or a deploy, so it can be cancelled.
 *
 * Cancelling does two things: the trend_runs row becomes `cancelled` with a
 * compare-and-set on the status that was read, and every queued/running
 * `scraper_runs` row pointing at it is closed too, so no worker claims work for
 * a scan the team already stopped.
 */
import { RUNS_TABLE, isOrphanedRunningScan, linkedTrendRunJobs } from "./items.js";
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
  const status = String(data.status);
  if (status !== "queued" && status !== "running") {
    return { error: "not_queued", status };
  }

  if (status === "running") {
    // A failed link read proves nothing, so it refuses the cancel rather than
    // stopping a scan that may still be alive.
    const linked = await linkedTrendRunJobs(supabase).catch(() => null);
    if (!linked || !isOrphanedRunningScan(data, linked, { now: now.getTime() })) {
      return { error: "not_queued", status };
    }
  }

  const by = user?.email || user?.id || "a team member";
  const { data: updated, error: updateError } = await supabase
    .from(RUNS_TABLE)
    .update({
      status: "cancelled",
      finished_at: now.toISOString(),
      error_msg: `Cancelled by ${by}`,
    })
    .eq("id", id)
    .eq("status", status)
    .select("*");
  if (updateError) throw new Error(updateError.message || "Failed to cancel the scan");

  const run = (updated || [])[0] || null;
  if (!run) {
    // The worker changed the row between the read and the update.
    return { error: "not_queued", status: "running" };
  }

  const jobsClosed = await closeTrendRunJobs(supabase, id, {
    message:
      status === "running"
        ? "Cancelled after the worker stopped"
        : "Cancelled before the worker claimed it",
    now,
  });
  return { run, jobsClosed };
}
