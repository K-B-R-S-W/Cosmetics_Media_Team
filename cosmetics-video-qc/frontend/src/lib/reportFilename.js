/**
 * The stored video filename, as a person should see it.
 *
 * CHECKPOINT 13 D15.2. A stored filename carries the upload's UUID as a prefix:
 *
 *   4914958e-5617-4c7a-9c0e-2f2b7c8f2914_New Meta.mp4
 *
 * That prefix is a storage key detail, never part of the name. The Dashboard's
 * "Recent Video Quality Reports" card printed it verbatim, so the owner saw a UUID
 * instead of the report name.
 *
 * The rule is exactly one leading 8-4-4-4-12 hex GUID followed by an underscore,
 * case-insensitive. Nothing else is touched:
 *
 *   "<uuid>_New Meta.mp4"          -> "New Meta.mp4"
 *   "<uuid>_report_final_v2.mp4"   -> "report_final_v2.mp4"   (nested underscores kept)
 *   "New Meta.mp4"                 -> "New Meta.mp4"          (unchanged)
 *   "<uuid>-New Meta.mp4"          -> unchanged (a hyphen is not the separator)
 *   "clip_<uuid>_New Meta.mp4"     -> unchanged (the GUID must be LEADING)
 *
 * The stored value is never rewritten: this is display-only.
 */

const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i;

/** Remove one leading UUID prefix, if present. */
export function stripUuidPrefix(value) {
  return String(value || "").replace(UUID_PREFIX, "");
}

/**
 * The display name for a report, used by the Dashboard card.
 *
 * `activeJobs.displayFilename` has the same job for the "running now" list and
 * already falls back to "unknown"; this keeps that behaviour in one place for the
 * Dashboard too. History and the PDF keep using `stripUuidPrefix` directly because
 * they have their own fallbacks.
 */
export function displayReportFilename(value) {
  const stripped = stripUuidPrefix(String(value || "")).trim();
  return stripped || "Unknown video";
}
