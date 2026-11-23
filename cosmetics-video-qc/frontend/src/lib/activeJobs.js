// RUN 8: the shared "running now" list. Every signed-in team member reads the
// same queued/running jobs; the list is read-only and never wakes the worker.
import { stripUuidPrefix } from "./historyList.js";
import { HEARTBEAT_STALE_MS, STALE_QUEUE_PROBLEM_SEC } from "./healthContract.js";

export const ACTIVE_JOB_LIMIT = 10;
export const ACTIVE_JOB_STATUSES = ["queued", "running"];

function parseMs(value) {
  if (!value) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

function normalizePlatformList(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  return [...new Set(
    list
      .map((item) => String(item || "").trim().toLowerCase())
      .filter(Boolean),
  )];
}

function videoFilename(row) {
  const relation = Array.isArray(row?.videos) ? row.videos[0] : row?.videos;
  return relation?.filename || row?.filename || "";
}

// The same display rule as History and the PDF: an old storage UUID prefix is
// never part of the name a person sees or the duplicate guard compares.
export function displayFilename(value) {
  const stripped = stripUuidPrefix(String(value || "")).trim();
  return stripped || "unknown";
}

// Running: the existing 120 s heartbeat threshold. Queued: past the existing
// 180 s problem threshold (30 s is only the wake trigger, far too eager to label
// a normal on-demand start). A missing timestamp is unknown, never "stalled".
export function isActiveJobStalled({ status, heartbeatAt, startedAt, createdAt }, now = Date.now()) {
  if (status === "running") {
    const heartbeat = parseMs(heartbeatAt);
    if (Number.isFinite(heartbeat)) return now - heartbeat > HEARTBEAT_STALE_MS;
    const started = parseMs(startedAt);
    if (Number.isFinite(started)) return now - started > HEARTBEAT_STALE_MS;
    return false;
  }
  if (status === "queued") {
    const queued = parseMs(createdAt);
    return Number.isFinite(queued) && now - queued > STALE_QUEUE_PROBLEM_SEC * 1000;
  }
  return false;
}

export function mapActiveJob(row, { userId = null, userEmail = null, now = Date.now() } = {}) {
  const status = String(row?.status || "").toLowerCase();
  if (!ACTIVE_JOB_STATUSES.includes(status)) return null;

  const creatorId = row.created_by ?? null;
  const creatorEmail = String(row.created_by_email || "").trim();
  const emailMatches = Boolean(
    creatorEmail
    && userEmail
    && creatorEmail.toLowerCase() === String(userEmail).trim().toLowerCase(),
  );
  // User id is authoritative when both sides have one; email is the fallback
  // for an old row whose creator id was never stored.
  const startedByMe = creatorId && userId
    ? String(creatorId) === String(userId)
    : emailMatches;

  const createdAt = row.created_at || null;
  const startedAt = row.started_at || null;
  const heartbeatAt = row.heartbeat_at || null;
  const progress = Number(row.progress_pct);

  return {
    jobId: row.id,
    filename: displayFilename(videoFilename(row)),
    startedBy: creatorEmail || "unknown",
    startedByMe,
    status,
    currentStage: row.current_stage || status,
    progressPct: Number.isFinite(progress) ? progress : 0,
    createdAt,
    startedAt,
    heartbeatAt,
    targetPlatforms: normalizePlatformList(row.target_platforms),
    stalled: isActiveJobStalled({ status, heartbeatAt, startedAt, createdAt }, now),
  };
}

export function mapActiveJobs(rows, options = {}) {
  const limit = Number.isInteger(options.limit) ? options.limit : ACTIVE_JOB_LIMIT;
  return (Array.isArray(rows) ? rows : [])
    .map((row) => mapActiveJob(row, options))
    .filter(Boolean)
    .sort((a, b) => {
      const left = parseMs(a.createdAt);
      const right = parseMs(b.createdAt);
      if (!Number.isFinite(left) && !Number.isFinite(right)) return 0;
      if (!Number.isFinite(left)) return 1;
      if (!Number.isFinite(right)) return -1;
      return left - right;
    })
    .slice(0, limit);
}
