// RUN 8: running the same video twice costs money. The server is authoritative:
// the client pre-check is only a friendlier first line of defence.
import { ACTIVE_JOB_STATUSES, displayFilename } from "./activeJobs.js";

const DUPLICATE_LOOKUP_LIMIT = 100;

function rowFilename(row) {
  const relation = Array.isArray(row?.videos) ? row.videos[0] : row?.videos;
  return relation?.filename || row?.filename || "";
}

export function sameDisplayFilename(left, right) {
  return displayFilename(left).toLowerCase() === displayFilename(right).toLowerCase();
}

export function findDuplicateActiveJob(rows, filename) {
  for (const row of Array.isArray(rows) ? rows : []) {
    const status = String(row?.status || "").toLowerCase();
    if (!ACTIVE_JOB_STATUSES.includes(status)) continue;
    if (sameDisplayFilename(rowFilename(row), filename)) return row;
  }
  return null;
}

export async function findDuplicateActiveJobInDb(supabase, filename) {
  const { data, error } = await supabase
    .from("analysis_jobs")
    .select("id, status, created_at, created_by_email, videos(filename)")
    .in("status", ACTIVE_JOB_STATUSES)
    .order("created_at", { ascending: true })
    .limit(DUPLICATE_LOOKUP_LIMIT);
  if (error) return { error, job: null };
  return { error: null, job: findDuplicateActiveJob(data, filename) };
}

export function duplicateJobPayload(row) {
  return {
    error: "duplicate_running",
    jobId: row?.id || null,
    startedBy: String(row?.created_by_email || "").trim() || "unknown",
    filename: displayFilename(rowFilename(row)),
  };
}
