/**
 * Competitor check constants mirrored for the frontend (P4.1 A2).
 *
 * The backend owns the rule (`backend/config/competitor_check.py`); these values only
 * drive the copy and the confirmation prompt, so a drift can never change behaviour.
 */
export const CHECK_COOLDOWN_MINUTES = 60;
export const STATUS_POLL_SECONDS = 3;
export const MAX_ITEMS_BEFORE_CONFIRMATION = 10;

export function formatCost(value) {
  if (value === null || value === undefined || value === "") return "not available";
  const number = Number(value);
  if (!Number.isFinite(number)) return "not available";
  return `$${number.toFixed(4)}`;
}

export function cooldownMessage(minutes = CHECK_COOLDOWN_MINUTES) {
  return `Checked within the last ${minutes} minutes. Use force to run again.`;
}

/** The label under the "Check progress" control. */
export function checkStatusLabel(run) {
  if (!run) return "No check yet";
  const status = String(run.status || "").toLowerCase();
  if (status === "queued") return "Queued";
  if (status === "running") return "Running";
  if (status === "completed") return "Completed";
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
