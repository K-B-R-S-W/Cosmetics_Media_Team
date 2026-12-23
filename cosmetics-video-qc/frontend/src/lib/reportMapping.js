export function formatSec(s) {
  if (s === null || s === undefined || isNaN(s)) return null;
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatFindingTimestamp(start, end, fallback = null) {
  if (start !== null && start !== undefined && !isNaN(start)) {
    const startFmt = formatSec(start);
    const hasEnd = end !== null && end !== undefined && !isNaN(end);
    // The end is first rounded to the one decimal the finding text uses, then floored,
    // so "32.0 s" cannot show as 00:31 when the stored end is 31.99 (float noise),
    // while 21.5 s still reads 00:21.
    const endFmt = hasEnd ? formatSec(Math.floor(Math.round(Number(end) * 10) / 10 + 1e-9)) : startFmt;
    if (startFmt !== null) {
      return (endFmt !== null && endFmt !== startFmt) ? `${startFmt} - ${endFmt}` : startFmt;
    }
  }
  return fallback;
}

export function mapAudioLoudness(audio) {
  if (!audio || typeof audio !== "object") return null;
  // EBU R128 integrated loudness (preprocessor.audio_loudness.measure_loudness).
  // null means "not measured" — the UI must never invent a number.
  return audio.lufs_integrated ?? null;
}

// P5 ISSUES fix: the true peak (dBTP) is measured but no longer an issue
// (true_peak_headroom is disabled), so it is shown in the Analyzer details only.
export function mapAudioTruePeak(audio) {
  if (!audio || typeof audio !== "object") return null;
  const raw = audio.true_peak_dbtp ?? (audio.loudness || {}).true_peak_dbtp ?? null;
  const value = Number(raw);
  return raw !== null && raw !== "" && Number.isFinite(value) ? value : null;
}

// Voice vs music, measured from separated audio (backend preprocessor/voice_music.py).
// null unless the worker really measured it: an off / not-installed / failed run, or an
// older report without the block, must never show a number.
export function mapVoiceMusic(audio) {
  const block = audio && typeof audio === "object" ? audio.voice_music : null;
  if (!block || typeof block !== "object" || block.measured !== true) return null;
  const num = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  return {
    voicePresent: block.voice_present === true,
    voiceActivePct: num(block.voice_active_pct),
    gapDb: block.voice_present === true ? num(block.voice_minus_music_db) : null,
    within6Pct: block.voice_present === true ? num(block.music_within_6db_pct) : null,
  };
}

export function extractReportWarnings(fullReportJson) {
  const warnings = fullReportJson?.artifacts?.warnings;
  return Array.isArray(warnings) ? warnings : [];
}

export function mapVideoEvent(event, index) {
  if (!event || typeof event !== "object") return null;
  const start = event.start_s ?? event.start_sec ?? null;
  const end = event.end_s ?? event.end_sec ?? null;
  const category = String(event.category || "camera_motion").toLowerCase();
  const rawType = event.event_type || event.type || category;
  return {
    id: event.id || `${rawType}-${index}`,
    timestamp: formatFindingTimestamp(start, end),
    type: String(rawType).replace(/_/g, " "),
    category,
    description: event.description || "",
    confidence: typeof event.confidence === "number" ? event.confidence : null,
    source: String(event.source || "").toLowerCase(),
    confirmedBy: Array.isArray(event.confirmed_by) ? event.confirmed_by : [],
    unconfirmed: Boolean(event.unconfirmed_by_opencv),
  };
}

export function mapVideoEvents(events) {
  if (!Array.isArray(events)) return [];
  return events.map(mapVideoEvent).filter(Boolean);
}

// AI suggestions are NOT measured findings. They live in their own section and
// never reach the issues list, the FIX/CHECK counts, the verdict or the lock.
// The label is a display constant: an old stored job may still carry the old
// "(not measured)" string, so the UI never reads that stored label.
export const AI_SUGGESTION_LABEL = "AI suggestion";

export function mapAiSuggestions(value) {
  if (!value || typeof value !== "object") return null;
  const items = Array.isArray(value.items) ? value.items : [];
  return {
    status: value.status || "ok",
    note: typeof value.note === "string" && value.note.trim() ? value.note.trim() : null,
    items: items
      .filter((item) => item && typeof item === "object")
      .map((item, index) => {
        const agent = item.agent || "ai";
        // dedupe_ai_suggestions() keeps the first reviewer's copy and records the
        // others here, so one card can say it was flagged by both reviewers.
        const alsoFlaggedBy = Array.isArray(item.also_flagged_by)
          ? item.also_flagged_by.map((value) => String(value || "")).filter(Boolean)
          : [];
        return {
          id: item.id || `ai-suggestion-${index + 1}`,
          title: item.title || "AI suggestion",
          agent,
          agentLabel: [agent, ...alsoFlaggedBy.filter((value) => value !== agent)].join(" + "),
          alsoFlaggedBy,
          model: item.model || null,
          label: AI_SUGGESTION_LABEL,
          measured: false,
          timestamp:
            formatFindingTimestamp(item.timestamp_start_sec, item.timestamp_end_sec)
            || "unknown",
          evidence: item.evidence || "",
        };
      }),
  };
}

// RUN 5n / Part 3: stages that cannot call a network model by design.
//
// The worker records `model: null` for these, which is TRUE. The old mapping
// flattened that null to "unknown", so a deterministic stage looked like a
// provenance failure. The distinction is now:
//   * a ledger model       -> show it (even on a deterministic stage)
//   * one of these stages  -> "no model"
//   * status "skipped"     -> "not run"
//   * anything else        -> "unknown" (amber), a real gap worth investigating
export const NO_MODEL_STAGES = new Set([
  "preprocessing",
  "quality",
  "qc_checks",
  "qc_judge",
  "prediction",
  "reporting",
]);

export function stageModelLabel(stage, model, status) {
  // (a) Ledger first: if this stage really used a model, say so. An AI-finders-on
  // run records the audio model under qc_judge, so qc_judge must NOT read
  // "no model" just because it is in the deterministic list.
  const text = typeof model === "string" ? model.trim() : "";
  if (text) return text;
  // (b) A stage that never calls a model.
  if (NO_MODEL_STAGES.has(String(stage || ""))) return "no model";
  // (c) A stage that did not run at all.
  if (String(status || "").toLowerCase() === "skipped") return "not run";
  // (d) Expected a model, has no ledger rows: the honest gap.
  return "unknown";
}

// P3.3 B2 (A8): the saved audit trail — one row per stage with the model, the
// prompt version, the stage seconds and its status. Nothing is invented: a
// missing value stays null and the UI labels it from the stage's nature.
// Pipeline order for the Run details table; a stage not listed sorts last, in the
// order the backend reported it.
export const RUN_STAGE_ORDER = [
  "preprocessing", "speech_music", "ocr", "quality", "vision_events", "classification",
  "visual_review", "brand_review", "audio_review", "qc_checks", "qc_judge",
  "intelligence", "prediction", "reporting",
];

function runStageRank(stage) {
  const index = RUN_STAGE_ORDER.indexOf(String(stage || ""));
  return index === -1 ? RUN_STAGE_ORDER.length : index;
}

export function mapRunAudit(audit) {
  if (!audit || typeof audit !== "object") return null;
  const stages = audit.stages && typeof audit.stages === "object" ? audit.stages : {};
  const rows = Object.entries(stages)
    .filter(([, row]) => row && typeof row === "object")
    .map(([stage, row]) => {
      const status = String(row.status || "unknown").toLowerCase();
      // RUN 5n / Part 3: keep the backend's honest null instead of flattening it.
      const model = typeof row.model === "string" && row.model.trim() ? row.model : null;
      const modelLabel = stageModelLabel(stage, model, status);
      return {
        stage,
        model,
        modelLabel,
        // Only a stage that should have a model but has no rows is amber.
        modelUncertain: modelLabel === "unknown",
        // RUN 4 / Step 5: what actually ran. A stage that called no model keeps
        // "unknown" instead of guessing a provider.
        provider: row.provider || "unknown",
        endpoint: row.endpoint || "unknown",
        promptVersion: row.prompt_version || "unknown",
        seconds: typeof row.seconds === "number" ? row.seconds : null,
        status,
        skipReason: row.skip_reason || null,
      };
    });
  rows.sort((a, b) => runStageRank(a.stage) - runStageRank(b.stage));
  return {
    startedAt: audit.started_at || null,
    finishedAt: audit.finished_at || null,
    git: audit.git || null,
    stages: rows,
  };
}

// P3.3 B2 (A4): the one reconciled CTA verdict and its sources.
export function mapCtaVerdict(verdict) {
  if (!verdict || typeof verdict !== "object") return null;
  const raw = String(verdict.verdict || "").toLowerCase();
  const allowed = ["present", "missing", "unclear"];
  return {
    verdict: allowed.includes(raw) ? raw : "unclear",
    conflict: Boolean(verdict.conflict),
    confidence: typeof verdict.confidence === "number" ? verdict.confidence : (verdict.confidence || null),
    sources: Array.isArray(verdict.sources)
      ? verdict.sources
          .filter((source) => source && typeof source === "object")
          .map((source) => ({
            source: source.source || "unknown",
            polarity: String(source.polarity || "unclear").toLowerCase(),
            evidenceId: source.evidence_id || null,
          }))
      : [],
  };
}

// P3.4: the deterministic technical-quality block (ffprobe + OpenCV, no AI).
// One row per metric; a metric that could not be measured keeps value null and
// says "not measured". A null rating means "measured but not rated" (camera
// shake has no calibrated cut yet), which the page shows as "measured".
export function mapQuality(quality) {
  if (!quality || typeof quality !== "object") return null;
  const metrics = Array.isArray(quality.metrics) ? quality.metrics : [];
  const rows = metrics
    .filter((metric) => metric && typeof metric === "object")
    .map((metric) => ({
      id: metric.id || "metric",
      label: metric.label || metric.id || "Metric",
      value:
        typeof metric.value === "number" && Number.isFinite(metric.value)
          ? metric.value
          : null,
      unit: metric.unit || "",
      rating: typeof metric.rating === "string" && metric.rating ? metric.rating : null,
      detail: metric.detail || "",
    }));
  if (rows.length === 0) return null;
  const resolution =
    quality.resolution && typeof quality.resolution === "object" ? quality.resolution : {};
  return {
    metrics: rows,
    width: Number.isFinite(resolution.width) ? resolution.width : null,
    height: Number.isFinite(resolution.height) ? resolution.height : null,
    fps: Number.isFinite(resolution.fps) ? resolution.fps : null,
    seconds: Number.isFinite(quality.seconds) ? quality.seconds : null,
  };
}

export function mapFindingRow(f, i) {
  const start = f.timestamp_start ?? f.timestamp_start_sec;
  const end = f.timestamp_end ?? f.timestamp_end_sec;
  const rawTs = f.timestamp;
  // P3.3 B1 (A1/A2): the backend marks evidence it could not ground as "unknown"
  // (timestamp outside the video, or an absence finding with no frame/segment).
  const evidence = f.evidence && typeof f.evidence === "object" ? f.evidence : {};
  const evidenceStatus = String(evidence.status || f.evidence_status || "").toLowerCase() || null;
  const formattedTs = (start !== undefined && start !== null)
    ? formatFindingTimestamp(start, end)
    : (rawTs || null);

  return {
    id: f.id || `f-${i + 1}`,
    title: f.title || "Quality Finding",
    severity: (f.severity || "RECOMMENDED").toUpperCase(),
    // P5 STEP 3: display label only ("FIX"/"CHECK"); the stored value is untouched.
    severityLabel: severityLabel(f.severity),
    category: f.category || "visual",
    timestamp: evidenceStatus === "unknown" ? "unknown" : formattedTs,
    timestampStart: start ?? null,
    evidenceStatus,
    description: f.description || "",
    recommendation: f.recommendation || "",
  };
}

// The marked frame of each on-screen text issue. The findings table has no evidence
// column, so a row is matched to its saved report item by title, text and start time.
// An older report, or an issue about the whole video, simply has no picture.
export function attachIssueImages(findings, reportItems, issueImages) {
  if (!issueImages || typeof issueImages !== "object" || !Array.isArray(reportItems)) return findings;
  const matchKey = (title, description, start) =>
    [title || "", description || "", start === null || start === undefined ? "" : Number(start)].join("|");
  const byIssue = new Map();
  for (const item of reportItems) {
    const image = issueImages[item?.evidence?.values?.image_key];
    if (typeof image === "string" && image.startsWith("data:image/jpeg;base64,")) {
      byIssue.set(matchKey(item.title, item.description, item.timestamp_start), image);
    }
  }
  return findings.map((finding) => {
    const image = byIssue.get(matchKey(finding.title, finding.description, finding.timestampStart));
    return image ? { ...finding, image } : finding;
  });
}

// --------------------------------------------------------------------------- //
// Fixed versions: what changed since the earlier version (information only)
// --------------------------------------------------------------------------- //
export const RECHECK_RESULTS = ["still_there", "new", "please_check", "fixed"];

function recheckSide(issue, images) {
  if (!issue || typeof issue !== "object") return null;
  const image = images?.[issue.evidence?.values?.image_key];
  return {
    ...mapFindingRow(issue, 0),
    ...(typeof image === "string" && image.startsWith("data:image/jpeg;base64,") ? { image } : {}),
  };
}

/** The job ids whose saved pictures the comparison shows. */
export function recheckImageJobIds(recheck) {
  const items = Array.isArray(recheck?.items) ? recheck.items : [];
  return [...new Set(items.map((item) => item?.before_job_id).filter(Boolean))];
}

/**
 * The saved comparison, ready to draw. `imagesByJob` maps a job id to that report's own
 * issue pictures: the earlier version keeps its pictures, they are never copied.
 */
export function mapRecheck(recheck, ownImages, imagesByJob = {}) {
  if (!recheck || typeof recheck !== "object") return null;
  const items = (Array.isArray(recheck.items) ? recheck.items : [])
    .filter((item) => RECHECK_RESULTS.includes(item?.result))
    .map((item, index) => ({
      id: `recheck-${index + 1}`,
      result: item.result,
      note: typeof item.note === "string" ? item.note : "",
      beforeJobId: item.before_job_id || null,
      before: recheckSide(item.before, imagesByJob[item.before_job_id]),
      after: recheckSide(item.after, ownImages),
    }))
    .filter((item) => item.before || item.after)
    .sort((a, b) => RECHECK_RESULTS.indexOf(a.result) - RECHECK_RESULTS.indexOf(b.result));
  const counts = Object.fromEntries(
    RECHECK_RESULTS.map((result) => [result, items.filter((item) => item.result === result).length]),
  );
  return {
    status: recheck.status === "compared" ? "compared" : "unavailable",
    reason: typeof recheck.reason === "string" ? recheck.reason : "",
    baseVersion: Number(recheck.base_version) || null,
    version: Number(recheck.version) || null,
    counts,
    items,
  };
}

// --------------------------------------------------------------------------- //
// P5 STEP 3: labels (display only)
// --------------------------------------------------------------------------- //
// must_fix shows as "FIX", recommended as "CHECK"; "strategic" is not shown.
// Nothing here changes what is stored in the database.
export const SEVERITY_LABELS = {
  MUST_FIX: "FIX",
  RECOMMENDED: "CHECK",
};

export function severityLabel(value) {
  const raw = String(value || "").toUpperCase();
  return SEVERITY_LABELS[raw] || null;
}

// The Issues list the Analyzer renders: only entries with a label (so a
// strategic entry, or anything the backend did not approve, is not shown).
export function visibleIssues(findings) {
  if (!Array.isArray(findings)) return [];
  return findings.filter((finding) => Boolean(severityLabel(finding && finding.severity)));
}

// The same sentence the PDF uses when there is nothing to fix.
export const NO_ISSUES_TEXT = "No actionable QC issues detected.";

// --------------------------------------------------------------------------- //
// P5 ISSUES fix: ONE verdict helper (display only)
// --------------------------------------------------------------------------- //
// The backend stores READY / STRATEGIC_REVIEW / NEEDS_FIXES (unchanged). This
// module is the only place that turns a stored verdict into what the Analyzer,
// the Dashboard and the History list show: READY is green, STRATEGIC_REVIEW is
// amber, NEEDS_FIXES is red, and anything else is neutral grey with its raw text
// (the UI never invents a verdict and never turns a missing one into a pass).
//
// RUN 5n / Part 3: the stored value READY is still "READY", but the operator-facing
// word is "Passed", matching the PDF. The stored column is never rewritten.
export const VERDICT_DISPLAY = {
  READY: { label: "Passed", tone: "pass" },
  STRATEGIC_REVIEW: { label: "Checks suggested", tone: "warn" },
  NEEDS_FIXES: { label: "Needs fixes", tone: "fail" },
};

// tone -> inline style pieces, so every page shows the same colours.
export const VERDICT_TONES = {
  pass: {
    background: "rgba(16, 185, 129, 0.2)",
    color: "var(--pass)",
    border: "rgba(16, 185, 129, 0.4)",
  },
  warn: {
    background: "rgba(245, 158, 11, 0.15)",
    color: "var(--recommended)",
    border: "rgba(245, 158, 11, 0.4)",
  },
  fail: {
    background: "rgba(239, 68, 68, 0.2)",
    color: "var(--must-fix)",
    border: "rgba(239, 68, 68, 0.4)",
  },
  neutral: {
    background: "rgba(148, 163, 184, 0.15)",
    color: "var(--text-secondary)",
    border: "rgba(148, 163, 184, 0.35)",
  },
};

export const INCOMPLETE_REVIEW = { label: "Incomplete review", tone: "warn" };

export const DEGRADED_STAGES = ["ocr", "qc_checks", "speech_music", "classification", "vision_events"];
const BAD_STAGE_STATUSES = new Set(["failed", "degraded", "error"]);

function normalizeStage(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function degradedStageKeys(report) {
  const keys = new Set();
  for (const stage of report?.runAudit?.stages || []) {
    const key = normalizeStage(stage?.stage);
    if (DEGRADED_STAGES.includes(key) && BAD_STAGE_STATUSES.has(String(stage?.status || "").toLowerCase())) {
      keys.add(key);
    }
  }
  for (const warning of report?.warnings || []) {
    const key = normalizeStage(warning?.agent || warning?.stage || warning?.name);
    if (DEGRADED_STAGES.includes(key)) keys.add(key);
  }
  return [...keys];
}

// RUN 4 / Step 5: "N checks did not run" must be the REAL number of checks that
// could not measure, not the number of degraded stages. The worker records every
// check state in findings.checks (measured / unavailable / disabled), so the count
// is taken from there when that map exists. Disabled checks are not "did not run".
export function unavailableCheckCount(report) {
  const checks = report?.checks;
  const hasChecks = Boolean(checks && typeof checks === "object" && Object.keys(checks).length > 0);
  if (hasChecks) {
    const unavailable = Object.values(checks)
      .filter((state) => String(state || "").toLowerCase() === "unavailable");
    if (unavailable.length > 0) return unavailable.length;
  }
  const keys = degradedStageKeys(report);
  if (keys.length > 0) return keys.length;
  const hasStages = Array.isArray(report?.runAudit?.stages) && report.runAudit.stages.length > 0;
  const hasWarnings = Array.isArray(report?.warnings) && report.warnings.length > 0;
  if (hasChecks || hasStages || hasWarnings) return 0;
  return String(report?.status || "").toLowerCase() === "degraded" ? 1 : 0;
}

export function mapPresenters(value) {
  if (!value || typeof value !== "object") return null;
  const rawList = Array.isArray(value.presenters) ? value.presenters : [];
  const presenters = rawList
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      personId: item.person_id ?? item.personId ?? null,
      thumbnail: typeof item.thumbnail === "string" && item.thumbnail.startsWith("data:image/") ? item.thumbnail : null,
      secondsOnScreen: Number(item.seconds_on_screen ?? item.secondsOnScreen ?? 0) || 0,
      shareOfVideo: Number(item.share_of_video ?? item.shareOfVideo ?? 0) || 0,
      isPresenter: Boolean(item.is_presenter ?? item.isPresenter),
      matched: Boolean(item.matched),
      similarity: item.similarity === null || item.similarity === undefined ? null : Number(item.similarity),
      nearMatch: item.near_match ?? item.nearMatch ?? null,
      recentCount: Number(item.recent_count ?? item.recentCount ?? 0) || 0,
      recentWindow: Number(item.recent_window ?? item.recentWindow ?? 0) || 0,
      inARow: Number(item.in_a_row ?? item.inARow ?? 0) || 0,
      earlierVideos: Array.isArray(item.earlier_videos ?? item.earlierVideos)
        ? (item.earlier_videos ?? item.earlierVideos)
        : [],
      message: typeof item.message === "string" && item.message.trim() ? item.message.trim() : null,
      detail: typeof item.detail === "string" && item.detail.trim() ? item.detail.trim() : null,
      firstSeen: Boolean(item.first_seen ?? item.firstSeen),
    }));
  const repeats = presenters.filter((p) => p.isPresenter && p.message);
  return {
    status: String(value.status || "measured"),
    presenters,
    repeats,
    sampledFrames: Number(value.sampled_frames ?? value.sampledFrames ?? 0) || 0,
    facesDetected: Number(value.faces_detected ?? value.facesDetected ?? 0) || 0,
    seconds: Number(value.seconds ?? 0) || 0,
  };
}

export function presenterWarningMessages(report) {
  const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
  const messages = [];
  for (const row of warnings) {
    if (!row || typeof row !== "object") continue;
    const isPresenter =
      String(row.warning_type || "").toLowerCase() === "presenter_failure"
      || normalizeStage(row.stage || row.agent) === "presenter";
    if (!isPresenter) continue;
    const text = String(row.message || "").trim();
    if (text && !messages.includes(text)) messages.push(text);
  }
  return messages;
}

export function intelligenceWarningMessages(report) {
  const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
  const messages = [];
  for (const row of warnings) {
    if (!row || typeof row !== "object") continue;
    const isIntel =
      String(row.warning_type || "").toLowerCase() === "intelligence_failure"
      || normalizeStage(row.stage || row.agent) === "intelligence";
    if (!isIntel) continue;
    const text = String(row.message || "").trim();
    if (text && !messages.includes(text)) messages.push(text);
  }
  return messages;
}

export function degradedStageCount(report) {
  return unavailableCheckCount(report);
}

// RUN 5 / Step 7: the operator needs the NAMES, not just a count. The check ids come
// from findings.checks (the real per-check state), rendered as readable labels.
// RUN 5n / Step 3: sustained_soft measures VIDEO SHARPNESS (Laplacian variance in
// preprocessor/video_quality.py), not audio. The old label said "Sustained soft
// audio", which made a sharpness gap look like a sound problem.
export const CHECK_LABELS = {
  resolution: "Resolution",
  aspect_ratio: "Aspect ratio",
  duration_limit: "Platform duration limit",
  hard_clipping: "Hard clipping",
  silence: "Silence",
  stutter: "Stutter",
  black_frames: "Black frames",
  freeze_frames: "Freeze frames",
  loudness_range: "Loudness range",
  sustained_soft: "Sustained soft focus",
  true_peak_headroom: "True peak headroom",
  watermark: "Watermark",
  text_cutoff: "Text cut off at the edge",
  safe_zone: "Safe zone",
  logo: "Logo",
  cta: "Call to action",
};

export function unavailableCheckNames(report) {
  const checks = report?.checks;
  if (!checks || typeof checks !== "object") return [];
  return Object.entries(checks)
    .filter(([, state]) => String(state || "").toLowerCase() === "unavailable")
    .map(([id]) => CHECK_LABELS[id] || id);
}

// RUN 5n / Step 3: WHY a check did not run.
//
// The worker already stores the reason: preprocessor/qc_checks.py writes a
// warning of type qc_check_unavailable with a check_id and a message such as
// "sustained_soft could not run: the sharpness measurement has no value
// (resolution too low to rate (576 px wide))". It reaches the app through
// extractReportWarnings, but nothing displayed it.
//
// The message is turned into plain words: drop the "check_id could not run: "
// prefix and the surrounding parentheses, so the note reads like a sentence
// instead of exposing a raw stage code.
export function checkUnavailableReason(report, checkId) {
  const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
  const match = warnings.find(
    (row) =>
      row && typeof row === "object"
      && String(row.check_id || "") === String(checkId)
      && String(row.warning_type || "") === "qc_check_unavailable",
  );
  if (!match) return null;
  return plainReason(match.message);
}

// check_id -> reason, in the order the checks appear, for the note.
export function unavailableCheckReasons(report) {
  const checks = report?.checks;
  if (!checks || typeof checks !== "object") return [];
  return Object.keys(checks)
    .filter((id) => String(checks[id] || "").toLowerCase() === "unavailable")
    .map((id) => ({
      id,
      label: CHECK_LABELS[id] || id,
      reason: checkUnavailableReason(report, id),
    }));
}

function plainReason(message) {
  const raw = String(message || "").trim();
  if (!raw) return null;
  // "sustained_soft could not run: the sharpness measurement has no value (...)"
  //   -> "the sharpness measurement has no value"
  let text = raw.replace(/^[a-z0-9_]+\s+could not run:\s*/i, "");
  text = text.replace(/\s*\(([^()]*)\)\s*$/, (_full, inner) => {
    // Keep an inner detail only when it explains something; a bare measurement
    // name adds nothing to a sentence the operator already sees.
    return /[a-z]/i.test(inner) ? ` (${inner})` : "";
  });
  return text.trim() || null;
}

// The note with reasons, e.g.
//   "1 check did not run (Sustained soft focus: the sharpness measurement has
//    no value (resolution too low to rate (576 px wide)))."
export function checksDidNotRunDetail(report) {
  const rows = unavailableCheckReasons(report);
  if (!rows.length) return null;
  const subject = rows.length === 1 ? "1 check did not run" : `${rows.length} checks did not run`;
  const parts = rows.map((row) => (row.reason ? `${row.label}: ${row.reason}` : row.label));
  return `${subject} (${parts.join("; ")})`;
}

export function isDegradedReport(report) {
  return degradedStageCount(report) > 0;
}

// RUN 5n / Step 2: ONE verdict derivation for every surface.
//
// Before this, each surface chose its own rule and they disagreed on the same
// job: the detail page said "Incomplete review" because one CHECK was
// unavailable, while History said "Needs fixes" because it only read
// reports.status, which stays "completed" for check-level degradation.
//
// The approved precedence is:
//     Needs fixes  >  Incomplete review  >  Checks suggested  >  Passed
//
// "N checks did not run" is a SEPARATE note (see checksDidNotRunNote below); it
// never replaces the verdict label. A job with a must-fix AND an unavailable
// check is "Needs fixes", because the actionable defect outranks the gap.
//
// The stored `verdict` column is untouched; this is display derivation only.
export function deriveVerdict(report) {
  const stored = verdictDisplay(report?.verdict);
  const mustFix = Number(report?.mustFixCount ?? report?.must_fix_count ?? 0);
  const hasMustFix = Number.isFinite(mustFix) && mustFix > 0;
  // A stored NEEDS_FIXES is authoritative even if the count column is missing.
  const needsFixes = hasMustFix || String(report?.verdict || "").trim().toUpperCase() === "NEEDS_FIXES";

  if (needsFixes) return { ...verdictDisplay("NEEDS_FIXES"), incomplete: isDegradedReport(report) };

  const incomplete = isDegradedReport(report);
  if (incomplete) return { ...INCOMPLETE_REVIEW, raw: stored.raw, incomplete: true };

  // No must-fix and nothing missing: the stored verdict decides the rest.
  return { ...stored, incomplete: false };
}

// The separate note. Returns null when nothing is missing, so callers render
// nothing rather than "0 checks did not run".
export function checksDidNotRunNote(report) {
  const count = unavailableCheckCount(report);
  if (!count) return null;
  const names = unavailableCheckNames(report);
  const subject = count === 1 ? "1 check did not run" : `${count} checks did not run`;
  return names.length > 0 ? `${subject} (${names.join(", ")})` : subject;
}

export function classificationIncomplete(report) {
  const stage = (report?.runAudit?.stages || []).find(
    (row) => normalizeStage(row?.stage) === "classification",
  );
  const badStage = Boolean(
    stage && BAD_STAGE_STATUSES.has(String(stage.status || "").toLowerCase()),
  );
  const warning = (report?.warnings || []).some(
    (row) => normalizeStage(row?.agent || row?.stage || row?.name) === "classification",
  );
  const confidence = report?.classification?.confidence;
  const zeroConfidence = confidence !== null && confidence !== undefined && Number(confidence) === 0;
  return Boolean(badStage || warning || zeroConfidence);
}

export function verdictDisplayForReport(report) {
  // RUN 5n / Step 2: delegates to the ONE derivation, so the detail page, the
  // History list, the PDF and the Dashboard cannot disagree again.
  return deriveVerdict(report);
}

export function verdictDisplay(value) {
  const raw = value === null || value === undefined ? "" : String(value).trim();
  const known = VERDICT_DISPLAY[raw.toUpperCase()];
  if (known) return { label: known.label, tone: known.tone, raw: raw || null };
  return { label: raw || "unknown", tone: "neutral", raw: raw || null };
}

export function verdictTone(tone) {
  return VERDICT_TONES[tone] || VERDICT_TONES.neutral;
}

// P5 STEP 1: the CTA verdict card is only shown next to a CTA finding. With the
// AI finders off there is no CTA finding, so the card is hidden.
const CTA_FINDING_PATTERN = /\bcta\b|call[-\s]?to[-\s]?action/i;

export function shouldShowCtaVerdict(finding, ctaVerdict) {
  if (!ctaVerdict || typeof ctaVerdict !== "object") return false;
  const text = `${(finding && finding.title) || ""} ${(finding && finding.description) || ""}`;
  return CTA_FINDING_PATTERN.test(text);
}

// V1: only an explicit "off" gets the note. "on" and old reports (missing) stay silent.
export function shouldShowAiFindersOffNote(report) {
  return report?.qcAiFindings === "off";
}
