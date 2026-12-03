import { formatCost, summariseRun } from "./competitorCheck.js";
import { formatLastSync } from "./competitorPosts.js";
import { formatElapsed } from "./competitorProgress.js";
import { redactSensitiveText } from "./competitorScanDetails.js";

export const CHECK_OUTCOME_REHYDRATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const CHECK_CAPTURE_CEILING = 90;
export const CHECK_DONE_PERCENT = 100;

export const CHECK_RUN_PHASES = [
  { key: "queued", label: "Queued" },
  { key: "starting", label: "Starting worker" },
  { key: "capturing", label: "Capturing ads" },
  { key: "building", label: "Building report" },
  { key: "done", label: "Done" },
];

const PHASE_INDEX = Object.fromEntries(
  CHECK_RUN_PHASES.map((phase, index) => [phase.key, index]),
);

function toPositiveCount(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.floor(num);
}

function durationSecondsFor(run) {
  const started = Date.parse(String(run?.started_at || ""));
  const finished = Date.parse(String(run?.finished_at || ""));
  if (!Number.isFinite(started) || !Number.isFinite(finished)) return null;
  const seconds = Math.max(0, Math.round((finished - started) / 1000));
  return seconds > 0 && seconds < 86_400 ? seconds : null;
}

export function checkRunProgressPercent(phase, { checked = null, total = null } = {}, prevPercent = null) {
  let percent = null;
  if (phase === "capturing") {
    const doneN = toPositiveCount(checked);
    const totalN = toPositiveCount(total);
    if (doneN !== null && totalN !== null && totalN > 0) {
      const scaled = Math.round((doneN * CHECK_CAPTURE_CEILING) / totalN);
      percent = Math.max(0, Math.min(CHECK_CAPTURE_CEILING, scaled));
    }
  } else if (phase === "building") {
    percent = CHECK_CAPTURE_CEILING;
  } else if (phase === "done") {
    percent = CHECK_DONE_PERCENT;
  }

  if (percent !== null && typeof prevPercent === "number" && Number.isFinite(prevPercent)) {
    const ceiling = phase === "done" ? CHECK_DONE_PERCENT : CHECK_CAPTURE_CEILING;
    percent = Math.min(ceiling, Math.max(percent, prevPercent));
  }
  return percent;
}

export function extractCheckStepLines(run) {
  const results = Array.isArray(run?.per_competitor_results) ? run.per_competitor_results : [];
  const lines = [];
  const seen = new Set();
  for (const row of results) {
    for (const source of [row?.tiktok_ads, row?.google_ads]) {
      const sourceLines = Array.isArray(source?.lines) ? source.lines : [];
      for (const line of sourceLines) {
        const clean = redactSensitiveText(line);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        lines.push(clean);
      }
    }
  }
  return lines;
}

export function checkRunProgressModel(run, { prevPercent = null } = {}) {
  if (!run || typeof run !== "object") return null;
  const status = String(run.status || "").toLowerCase();
  if (!["queued", "running", "completed"].includes(status)) return null;

  const total = Array.isArray(run.competitor_ids) && run.competitor_ids.length > 0
    ? run.competitor_ids.length
    : null;
  const results = Array.isArray(run.per_competitor_results) ? run.per_competitor_results : [];
  const checked = results.length;

  let phase;
  if (status === "queued") {
    phase = "queued";
  } else if (status === "completed") {
    phase = "done";
  } else if (total !== null && checked >= total) {
    phase = "building";
  } else if (total !== null || checked > 0) {
    phase = "capturing";
  } else {
    phase = "starting";
  }

  const percent = checkRunProgressPercent(phase, { checked, total }, prevPercent);
  const stepIndex = PHASE_INDEX[phase] ?? 0;

  let title;
  if (phase === "queued") title = "Progress check queued";
  else if (phase === "starting") title = "Starting worker";
  else if (phase === "capturing") title = "Capturing competitor ads";
  else if (phase === "building") title = "Building report";
  else title = "Check complete";

  let countText = null;
  if (total !== null) {
    countText = `Checked ${Math.min(checked, total)} of ${total} competitors`;
  } else if (checked > 0) {
    countText = `Checked ${checked} ${checked === 1 ? "competitor" : "competitors"}`;
  }

  let detailText;
  if (phase === "queued") detailText = "Waiting for the worker to start the check.";
  else if (phase === "starting") detailText = "Worker is starting up and preparing competitor captures.";
  else if (phase === "capturing") detailText = "Capturing active ads and snapshots per competitor.";
  else if (phase === "building") detailText = "Running TikTok/Google checks and building the report.";
  else detailText = "Check complete.";

  return {
    phase,
    title,
    label: CHECK_RUN_PHASES[stepIndex]?.label || "Working",
    stepIndex,
    steps: CHECK_RUN_PHASES.map((entry, index) => ({
      key: entry.key,
      label: entry.label,
      state: index < stepIndex ? "done" : index === stepIndex ? "current" : "todo",
    })),
    checked,
    total,
    countText,
    detailText,
    percent,
    indeterminate: percent === null,
    rows: summariseRun(run),
  };
}

export function checkRunOutcomeModel(run, { reportId = null, message = null, error = false } = {}) {
  const status = String(run?.status || "").toLowerCase();
  const isTerminal = ["completed", "failed", "refused", "cancelled"].includes(status);

  if (!isTerminal && !message) return null;

  const rawResults = Array.isArray(run?.per_competitor_results) ? run.per_competitor_results : [];
  const rows = rawResults
    .map((row, index) => {
      const errors = Array.isArray(row?.errors)
        ? row.errors.map((err) => redactSensitiveText(err)).filter(Boolean)
        : [];
      return {
        id: `${row?.name || row?.competitor_name || "competitor"}-${index}`,
        name: String(row?.name || row?.competitor_name || "Competitor").trim() || "Competitor",
        state: errors.length > 0 ? "failed" : "done",
        adsKept: toPositiveCount(row?.ads_kept) ?? 0,
        drops: toPositiveCount(row?.ads_dropped) ?? 0,
        snapshots: toPositiveCount(row?.snapshots) ?? 0,
        errors,
      };
    })
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === "failed" ? -1 : 1;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

  const failedCount = rows.filter((row) => row.state === "failed").length;
  const totalCompetitors = Array.isArray(run?.competitor_ids) && run.competitor_ids.length > 0
    ? run.competitor_ids.length
    : rows.length;
  const okCount = Math.max(0, rows.length - failedCount);
  const adsKeptTotal = rows.reduce((sum, row) => sum + row.adsKept, 0);
  const snapshotsTotal = rows.reduce((sum, row) => sum + row.snapshots, 0);
  const stepLines = extractCheckStepLines(run);
  const rawError = run?.error_message ? redactSensitiveText(run.error_message) : null;
  const costAvailable = run?.cost_usd !== null && run?.cost_usd !== undefined && run?.cost_usd !== "" && Number.isFinite(Number(run?.cost_usd));
  const costLabel = costAvailable ? formatCost(run.cost_usd) : null;
  const durationSec = durationSecondsFor(run);

  if (!isTerminal) {
    return {
      tone: error ? "failed" : "cancelled",
      icon: error ? "alert" : "slash",
      title: error ? "Check could not start" : "Check update",
      sentence: redactSensitiveText(message),
      chips: [],
      rows,
      stepLines,
      rawError: error ? redactSensitiveText(message) : null,
      costText: null,
      reportId: reportId || null,
      hasDetails: rows.length > 0 || stepLines.length > 0,
    };
  }

  let tone = "succeeded";
  let icon = "check";
  let title = "Check completed";
  let sentence = "";

  if (status === "completed") {
    if (failedCount > 0) {
      tone = "partial";
      icon = "clock";
      title = "Check completed with issues";
      sentence = `${okCount} of ${totalCompetitors || rows.length} competitors checked, ${failedCount} failed.`;
    } else {
      tone = "succeeded";
      icon = "check";
      title = "Check completed";
      const base = totalCompetitors > 0
        ? `Completed: ${totalCompetitors} ${totalCompetitors === 1 ? "competitor" : "competitors"} checked`
        : "Completed";
      sentence = costLabel ? `${base} · cost ${costLabel}` : `${base}.`;
    }
  } else if (status === "failed") {
    if (run?.error_message === "interrupted") {
      tone = "cancelled";
      icon = "slash";
      title = "Check interrupted";
      sentence = "The check was interrupted.";
    } else {
      tone = "failed";
      icon = "alert";
      title = "Check failed";
      sentence = "The check failed. Open View details for the technical reason.";
    }
  } else if (status === "cancelled") {
    tone = "cancelled";
    icon = "slash";
    title = "Check stopped";
    if (rows.length > 0 && totalCompetitors > 0) {
      sentence = `${rows.length} of ${totalCompetitors} competitors were captured before it stopped.`;
    } else if (rows.length > 0) {
      sentence = `${rows.length} ${rows.length === 1 ? "competitor was" : "competitors were"} captured before it stopped.`;
    } else if (run?.error_message === "Stopped before it started") {
      sentence = "Stopped before it started.";
    } else {
      sentence = "The check was stopped before any competitor finished.";
    }
  } else if (status === "refused") {
    tone = "cancelled";
    icon = "slash";
    title = "Refused (cooldown)";
    sentence = "Refused (cooldown)";
  }

  const chips = [];
  if (status === "completed" || status === "cancelled" || adsKeptTotal > 0) {
    chips.push(`${adsKeptTotal} ${adsKeptTotal === 1 ? "ad" : "ads"} kept`);
  }
  if (status === "completed" || status === "cancelled" || snapshotsTotal > 0) {
    chips.push(`${snapshotsTotal} ${snapshotsTotal === 1 ? "snapshot" : "snapshots"}`);
  }
  if (costLabel) {
    chips.push(`Cost ${costLabel}`);
  }
  if (durationSec !== null) {
    chips.push(`${formatElapsed(durationSec)} elapsed`);
  }

  return {
    tone,
    icon,
    title,
    sentence,
    chips: chips.slice(0, 4),
    rows,
    stepLines,
    rawError,
    costText: costLabel ? `Apify cost: ${costLabel}` : null,
    reportId: status === "cancelled" ? null : (reportId || null),
    hasDetails: rows.length > 0 || stepLines.length > 0 || Boolean(rawError),
  };
}

export function attachReportsToCheckRuns(runs = [], reports = []) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const safeReports = Array.isArray(reports) ? reports : [];
  const newestByRun = new Map();
  for (const row of safeReports) {
    if (!row?.id || !row?.check_run_id) continue;
    const existing = newestByRun.get(row.check_run_id);
    if (!existing) {
      newestByRun.set(row.check_run_id, row);
      continue;
    }
    const existingTs = Date.parse(String(existing.created_at || ""));
    const candidateTs = Date.parse(String(row.created_at || ""));
    if (Number.isFinite(candidateTs) && (!Number.isFinite(existingTs) || candidateTs > existingTs)) {
      newestByRun.set(row.check_run_id, row);
    }
  }

  const enrichedRuns = safeRuns.map((run) => {
    const report = run?.id ? newestByRun.get(run.id) || null : null;
    return {
      ...run,
      reportId: report?.id ?? null,
      reportStatus: report?.status ?? null,
      reportCreatedAt: report?.created_at ?? null,
    };
  });

  const latestWithReport = enrichedRuns.find((run) => run.reportId);
  const latestReport = latestWithReport
    ? {
      id: latestWithReport.reportId,
      status: latestWithReport.reportStatus,
      createdAt: latestWithReport.reportCreatedAt || latestWithReport.finished_at || latestWithReport.started_at || null,
      checkRunId: latestWithReport.id,
    }
    : null;

  return { runs: enrichedRuns, latestReport };
}

export function formatReportShortDate(createdAt) {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Colombo",
  }).format(date);
}

export function formatReportFromLabel(createdAt) {
  if (!createdAt) return null;
  const formatted = formatLastSync(createdAt);
  if (!formatted || formatted === "Not run yet") return null;
  return `from ${formatted}`;
}

export function checkButtonState(
  run,
  { checking = false, checkError = false, selectedCount = 0 } = {},
) {
  const status = String(run?.status || "").toLowerCase();
  const activeRun = !checkError && run && ["queued", "running"].includes(status);

  if (activeRun) {
    const progress = checkRunProgressModel(run);
    if (progress?.phase === "building") {
      return { visible: true, disabled: true, title: "A check is still finishing" };
    }
    return { visible: false, disabled: true, title: null };
  }

  if (checking && !checkError) {
    return { visible: false, disabled: true, title: null };
  }

  return {
    visible: true,
    disabled: selectedCount === 0,
    title: selectedCount === 0 ? "Pick at least one competitor" : undefined,
  };
}

export function isRecentCheckRun(
  run,
  { now = Date.now(), maxAgeMs = CHECK_OUTCOME_REHYDRATE_MAX_AGE_MS } = {},
) {
  if (!run || typeof run !== "object") return false;
  const status = String(run.status || "").toLowerCase();
  if (!["completed", "failed", "refused", "cancelled"].includes(status)) return false;
  const stamp = Date.parse(String(run.finished_at || run.started_at || ""));
  if (!Number.isFinite(stamp)) return true;
  return now - stamp <= maxAgeMs;
}

export function formatCheckDetailsAsText(outcome) {
  if (!outcome) return "";
  const lines = [outcome.title, outcome.sentence];
  if (outcome.rows?.length) {
    lines.push("");
    for (const row of outcome.rows) {
      const errSuffix = row.errors?.length ? ` - ${row.errors.join("; ")}` : "";
      lines.push(`- ${row.name}: ${row.state} · ${row.adsKept} ads kept · ${row.snapshots} snapshots${errSuffix}`);
    }
  }
  if (outcome.stepLines?.length) {
    lines.push("");
    for (const line of outcome.stepLines) lines.push(`- ${line}`);
  }
  if (outcome.rawError) {
    lines.push("");
    lines.push(`Error: ${outcome.rawError}`);
  }
  if (outcome.costText) {
    lines.push("");
    lines.push(outcome.costText);
  }
  return lines.join("\n").trim();
}
