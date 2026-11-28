// P4.3: History list for the Analyzer page. One row per saved report, shaped so
// the page never has to guess: a missing value says "unknown", never an invented one.

import { deriveVerdict } from "./reportMapping.js";
// The UUID-prefix rule now lives in ONE place (reportFilename.js), so the History
// row, the Dashboard card, the running-now list and the PDF name cannot drift.
import { stripUuidPrefix } from "./reportFilename.js";

const ALL_PLATFORMS = ["tiktok", "instagram", "facebook", "youtube"];

// Re-exported so existing importers (activeJobs.js, tests) keep working unchanged.
export { stripUuidPrefix };

export function formatHistoryPlatforms(platforms) {
  const unique = [...new Set(
    (Array.isArray(platforms) ? platforms : [])
      .map((value) => String(value || "").trim().toLowerCase())
      .filter(Boolean),
  )];
  if (!unique.length) return "unknown";
  if (ALL_PLATFORMS.every((platform) => unique.includes(platform))) {
    return "All platforms";
  }
  return unique.join(", ");
}

// The fallback select cannot embed relations, so fetch them by id and attach the
// same shape the primary query returns. This keeps the file name and every target
// platform even when the relation query is degraded.
export function enrichHistoryFallbackRows(rows, videoRows = [], jobRows = []) {
  const videos = new Map((videoRows || []).map((row) => [String(row.id), row]));
  const jobs = new Map((jobRows || []).map((row) => [String(row.id), row]));
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    videos: row?.videos ?? videos.get(String(row?.video_id)) ?? null,
    analysis_jobs: row?.analysis_jobs ?? jobs.get(String(row?.job_id)) ?? null,
  }));
}

export function formatHistoryDate(value) {
  if (!value) return "unknown";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown";
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

export function mapHistoryPlatforms(row) {
  if (Array.isArray(row?.platforms) && row.platforms.length > 0) {
    return row.platforms.map((value) => String(value).toLowerCase());
  }
  const relation = row?.analysis_jobs;
  const job = relation && typeof relation === "object" && !Array.isArray(relation) ? relation : {};
  const targets = job.target_platforms;
  if (Array.isArray(targets) && targets.length > 0) {
    return targets.map((value) => String(value).toLowerCase());
  }
  if (typeof targets === "string" && targets.trim()) {
    return [targets.trim().toLowerCase()];
  }
  if (row?.platform) return [String(row.platform).toLowerCase()];
  return [];
}

export function mapHistoryRow(row) {
  if (!row || typeof row !== "object") return null;
  const video = row.videos && typeof row.videos === "object" ? row.videos : {};
  const relation = row.analysis_jobs;
  const job = relation && typeof relation === "object" && !Array.isArray(relation) ? relation : {};
  const mustFix = Number(row.must_fix_count);
  const status = String(row.status || job.status || "unknown").toLowerCase();
  const platforms = mapHistoryPlatforms(row);
  const date =
    row.date && row.date !== "unknown"
      ? row.date
      : formatHistoryDate(
          row.created_at || job.created_at || job.started_at || job.finished_at,
        );
  return {
    id: row.id || null,
    jobId: row.jobId || row.job_id || null,
    videoId: row.video_id || null,
    date,
    createdAt: row.createdAt || row.created_at || job.created_at || null,
    filename: stripUuidPrefix(video.filename || row.filename || "unknown"),
    createdByEmail: job.created_by_email || row.created_by_email || "unknown",
    status,
    verdict: row.verdict || null,
    // RUN 5n / Step 2: the History row feeds the SAME derivation as the detail
    // page. `checks` comes from the JSON projection
    // (full_report_json->artifacts->checks); `status` is only the last-resort
    // fallback, because it stays "completed" when just a CHECK could not run.
    // An old row without check data therefore falls back to the stored verdict.
    verdictView: deriveVerdict({
      verdict: row.verdict || null,
      mustFixCount: Number.isFinite(mustFix) ? mustFix : 0,
      checks: row.checks && typeof row.checks === "object" ? row.checks : undefined,
      status,
    }),
    mustFixCount: Number.isFinite(mustFix) ? mustFix : 0,
    platforms,
    platformsLabel: formatHistoryPlatforms(platforms),
    hasPdf: Boolean(row.pdf_key),
  };
}

export function mapHistoryRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(mapHistoryRow).filter(Boolean);
}
