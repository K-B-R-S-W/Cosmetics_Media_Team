export const PROGRESS_SCANNING_CEILING = 95;
export const PROGRESS_SAVING_PERCENT = 97;
export const PROGRESS_DONE_PERCENT = 100;
export const DEFAULT_SCRAPER_HARD_TIMEOUT_SEC = 3600;

export const STALLED_SCRAPER_MESSAGE =
  "The worker stopped before finishing - this scan will be closed automatically.";

export const REUSED_PROGRESS_CLASSES = [
  "tr-notice",
  "tr-progress-card",
  "tr-progress-head",
  "tr-progress-title",
  "tr-progress-elapsed",
  "tr-progress-steps",
  "tr-progress-step",
  "tr-progress-step-dot",
  "tr-progress-track",
  "tr-progress-fill",
  "tr-progress-detail",
];

export const COMPETITOR_SCAN_PHASES = [
  { key: "queued", label: "Queued" },
  { key: "starting", label: "Starting worker" },
  { key: "scanning", label: "Scanning profiles" },
  { key: "saving", label: "Saving" },
  { key: "done", label: "Done" },
];

export const FOLLOWERS_REFRESH_PHASES = [
  { key: "queued", label: "Queued" },
  { key: "starting", label: "Starting worker" },
  { key: "scanning", label: "Refreshing followers" },
  { key: "saving", label: "Saving" },
  { key: "done", label: "Done" },
];

const PHASE_INDEX = Object.fromEntries(
  COMPETITOR_SCAN_PHASES.map((phase, index) => [phase.key, index]),
);

export const KNOWN_COMPETITOR_PHASES = new Set(
  COMPETITOR_SCAN_PHASES.map((phase) => phase.key),
);

function toCount(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return null;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.floor(number);
}

export function competitorProgressPercent(phase, { done = null, total = null } = {}) {
  if (phase === "scanning") {
    const doneN = toCount(done);
    const totalN = toCount(total);
    if (doneN === null || totalN === null || totalN <= 0) return null;
    const scaled = Math.round((doneN * PROGRESS_SCANNING_CEILING) / totalN);
    return Math.max(0, Math.min(PROGRESS_SCANNING_CEILING, scaled));
  }
  if (phase === "saving") return PROGRESS_SAVING_PERCENT;
  if (phase === "done") return PROGRESS_DONE_PERCENT;
  return null;
}

export function competitorScanProgress(scan) {
  if (!scan || typeof scan !== "object") return null;

  const status = String(scan.status || "").toLowerCase();
  const isFollowers = String(scan.runType || scan.run_type || "").toLowerCase() === "competitor_profiles";
  const rawProgress = scan.progress && typeof scan.progress === "object" ? scan.progress : {};
  const stored = String(rawProgress.phase ?? scan.progress_phase ?? "").toLowerCase();

  let phase;
  if (status === "queued") phase = "queued";
  else if (stored && KNOWN_COMPETITOR_PHASES.has(stored)) phase = stored;
  else phase = "starting";

  const done = toCount(rawProgress.done ?? scan.progress_done);
  const total = toCount(rawProgress.total ?? scan.progress_total);
  const rawLabel = rawProgress.label ?? scan.progress_label ?? null;
  const currentLabel = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : null;
  const percent = competitorProgressPercent(phase, { done, total });
  const stopping = Boolean(scan.cancelRequested);
  const phaseList = isFollowers ? FOLLOWERS_REFRESH_PHASES : COMPETITOR_SCAN_PHASES;
  const stepIndex = PHASE_INDEX[phase] ?? 0;

  let title;
  if (stopping) {
    title = isFollowers ? "Stopping follower refresh" : "Stopping competitor scan";
  } else if (phase === "queued") {
    title = isFollowers ? "Follower refresh queued" : "Competitor scan queued";
  } else if (phase === "starting") {
    title = isFollowers ? "Starting follower refresh" : "Starting competitor scan";
  } else if (phase === "saving") {
    title = isFollowers ? "Saving follower counts" : "Saving competitor posts";
  } else if (phase === "done") {
    title = isFollowers ? "Follower refresh complete" : "Competitor scan complete";
  } else {
    title = isFollowers ? "Refreshing follower counts" : "Scanning competitor profiles";
  }

  let countText = null;
  if (done !== null && total !== null && total > 0) {
    countText = isFollowers
      ? `Refreshed ${done} of ${total} profiles`
      : `Scanned ${done} of ${total} profiles`;
  }

  const stoppingText = isFollowers
    ? "Stopping after the current profile..."
    : "Stopping after the current profile...";

  return {
    phase,
    isFollowers,
    title,
    label: phaseList[stepIndex]?.label || "Working",
    stepIndex,
    steps: phaseList.map((entry, index) => ({
      key: entry.key,
      label: entry.label,
      state: index < stepIndex ? "done" : index === stepIndex ? "current" : "todo",
    })),
    done,
    total,
    currentLabel,
    countText,
    percent,
    indeterminate: percent === null,
    stopping,
    stoppingText,
    updatedAt: rawProgress.updatedAt ?? scan.progress_updated_at ?? null,
  };
}

export function elapsedSeconds(scan, now = Date.now()) {
  if (!scan) return null;
  if (String(scan.status || "").toLowerCase() === "queued") return null;
  const started = Date.parse(String(scan.startedAt || scan.started_at || ""));
  if (!Number.isFinite(started)) return null;
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return Number.isFinite(seconds) ? seconds : null;
}

export function formatElapsed(seconds) {
  if (seconds === null || seconds === undefined || seconds === "") return null;
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return null;
  const total = Math.floor(value);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function pastScraperHardDeadline(
  scan,
  now = Date.now(),
  hardTimeoutSec = DEFAULT_SCRAPER_HARD_TIMEOUT_SEC,
) {
  if (!scan) return false;
  if (String(scan.status || "").toLowerCase() !== "running") return false;
  const started = Date.parse(String(scan.startedAt || scan.started_at || ""));
  if (!Number.isFinite(started)) return false;
  const timeoutSec = Number(scan.hardTimeoutSec ?? hardTimeoutSec);
  const effectiveSec = Number.isFinite(timeoutSec) && timeoutSec > 0
    ? timeoutSec
    : DEFAULT_SCRAPER_HARD_TIMEOUT_SEC;
  return now - started > effectiveSec * 1000;
}
