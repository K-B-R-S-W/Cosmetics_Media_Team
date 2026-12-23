// RUN 2 / W8: the allow-listed optional QC checks, mirrored from
// backend/preprocessor/qc_checks.py:OPTIONAL_CHECKS.
//
// The API validates against this list, so a crafted payload cannot enable an
// arbitrary check, and the UI renders exactly these two.

export const OPTIONAL_CHECKS = [
  {
    id: "true_peak_headroom",
    label: "True peak headroom",
    hint: "Flags audio that clips above the true-peak ceiling.",
  },
  {
    id: "duration_limit",
    label: "Platform duration limit",
    hint: "Flags videos longer than the limits saved in Settings for TikTok, Instagram, Facebook and YouTube Shorts.",
  },
];

export const OPTIONAL_CHECK_IDS = OPTIONAL_CHECKS.map((check) => check.id);

/**
 * Normalise a client selection to the allow-list.
 *
 * Returns `null` for "no selection supplied" (so the caller stores NULL and every
 * check keeps its global setting), or an array of known ids. An unknown id is
 * dropped rather than rejected: a stale client sending a removed check should not
 * fail the upload.
 */
export function normalizeOptionalChecks(value) {
  if (value === undefined || value === null) return null;
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const wanted = new Set(list.map((item) => String(item).trim()));
  return OPTIONAL_CHECK_IDS.filter((id) => wanted.has(id));
}
