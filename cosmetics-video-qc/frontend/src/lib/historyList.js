// P4.3: History list for the Analyzer page. One row per saved report, shaped so
// the page never has to guess: a missing value says "unknown", never an invented one.

import { verdictDisplay } from "./reportMapping.js";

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
  const job = row?.analysis_jobs && typeof row.analysis_jobs === "object" ? row.analysis_jobs : {};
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
  const job = row.analysis_jobs && typeof row.analysis_jobs === "object" ? row.analysis_jobs : {};
  const mustFix = Number(row.must_fix_count);
  return {
    id: row.id || null,
    jobId: row.job_id || null,
    videoId: row.video_id || null,
    date: formatHistoryDate(row.created_at),
    createdAt: row.created_at || null,
    filename: video.filename || row.filename || "unknown",
    createdByEmail: job.created_by_email || row.created_by_email || "unknown",
    status: String(row.status || job.status || "unknown").toLowerCase(),
    verdict: row.verdict || null,
    // P5 ISSUES fix: the same label/tone the Analyzer and the Dashboard use.
    verdictView: verdictDisplay(row.verdict),
    mustFixCount: Number.isFinite(mustFix) ? mustFix : 0,
    platforms: mapHistoryPlatforms(row),
    hasPdf: Boolean(row.pdf_key),
  };
}

export function mapHistoryRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(mapHistoryRow).filter(Boolean);
}
