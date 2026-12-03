/**
 * Competitor check constants mirrored for the frontend (P4.1 A2).
 *
 * The backend owns the rule (`backend/config/competitor_check.py`); these values only
 * drive the copy and the confirmation prompt, so a drift can never change behaviour.
 */
export const CHECK_COOLDOWN_MINUTES = 60;
export const CHECK_STALE_QUEUE_MINUTES = 10;
export const CHECK_RUN_KIND = "brand_check";
export const POST_REFRESH_KIND = "post_refresh";
export const STATUS_POLL_SECONDS = 3;
export const MAX_ITEMS_BEFORE_CONFIRMATION = 10;
// Stop polling a run that never leaves queued; the worker may be offline.
export const CHECK_START_TIMEOUT_MS = 3 * 60 * 1000;

export function formatCost(value) {
  if (value === null || value === undefined || value === "") return "not available";
  const number = Number(value);
  if (!Number.isFinite(number)) return "not available";
  return `$${number.toFixed(4)}`;
}

export function cooldownMessage(minutes = CHECK_COOLDOWN_MINUTES) {
  return `Checked within the last ${minutes} minutes. Run anyway to start it now.`;
}

/**
 * Whether a stored run blocks a new check. Failed rows never block; a queued
 * row that no worker ever claimed is stale after CHECK_STALE_QUEUE_MINUTES.
 */
export function checkRunBlocksCooldown(
  run,
  { now = Date.now(), staleQueueMinutes = CHECK_STALE_QUEUE_MINUTES } = {},
) {
  const status = String(run?.status || "").toLowerCase();
  if (!["queued", "running", "completed"].includes(status)) return false;
  const started = Date.parse(String(run?.started_at || ""));
  if (!Number.isFinite(started)) return false;
  if (status === "queued" && now - started > staleQueueMinutes * 60 * 1000) return false;
  return true;
}

/** The live dialog line for the run's real state. */
export function checkRunStatusMessage(run) {
  if (!run) return "";
  const status = String(run.status || "").toLowerCase();
  if (status === "queued") return "Starting the worker…";
  if (status === "running") return "Running the check…";
  if (status === "completed") return "Completed";
  if (status === "cancelled") return "The check was stopped.";
  if (status === "failed") {
    return run.error_message === "interrupted" ? "The check was interrupted." : "The check failed.";
  }
  if (status === "refused") return "Refused (cooldown)";
  return status || "Unknown";
}

/** The label under the "Check progress" control. */
export function checkStatusLabel(run) {
  if (!run) return "No check yet";
  const status = String(run.status || "").toLowerCase();
  if (status === "queued") return "Queued";
  if (status === "running") return "Running";
  if (status === "completed") return "Completed";
  if (status === "cancelled") return "Stopped";
  if (status === "refused") return "Refused (cooldown)";
  if (status === "failed") return run.error_message ? `Failed: ${run.error_message}` : "Failed";
  return status || "Unknown";
}

/** Per-competitor progress lines for the live status area. */
export function summariseRun(run) {
  const results = run?.per_competitor_results || [];
  return results.map((row) => ({
    name: row.name || row.competitor_name || "competitor",
    state: (row.errors || []).length ? "failed" : "done",
    adsKept: row.ads_kept ?? 0,
    drops: row.ads_dropped ?? 0,
    snapshots: row.snapshots ?? 0,
  }));
}
