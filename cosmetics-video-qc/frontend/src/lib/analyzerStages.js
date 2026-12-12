export function mapStageNameToIndex(stage) {
  switch (stage) {
    case "queued":
    case "waiting":
    case "reclaim_cleanup":
      return 0;
    case "claimed": return 0;
    case "preprocessing": return 1;
    case "speech_music":
    case "transcription": return 2;
    case "visual":
    case "vision_events":
    case "classification":
    case "content_class": return 3;
    case "brand_compliance":
    case "qc_checks":
    case "qc_judge":
    case "qc_judging": return 4;
    case "competitive":
    case "intelligence": return 5;
    case "prediction": return 6;
    case "reporting":
    case "completed": return 7;
    default: return 0;
  }
}

export const STAGE_COUNT = 8;

// The worker writes these (stage, progress_pct) pairs, in order. They are the
// "settled" values a stage reports, not the moment it starts. Keeping the exact
// list here lets the display creep toward the next milestone without inventing
// a percentage or changing the worker.
export const PROGRESS_MILESTONES = [0, 15, 30, 45, 65, 70, 75, 85, 90, 95, 100];

// Circle index -> value the worker reports while that stage is current.
// 0 Upload (before queueing), 1 Preprocessing 15, 2 Transcription 30,
// 3 Vision 45/65, 4 QC 70/75, 5 Competitive 85, 6 Prediction 90,
// 7 Final Report 95, completed 100.
export const STAGE_REPORTED_PCT = [0, 15, 30, 45, 70, 85, 90, 95];

export const CREEP_STEP = 0.8;

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, number));
}

function roundOne(value) {
  return Math.round(value * 10) / 10;
}

export function nextProgressTarget(reportedPct) {
  const reported = clampPercent(reportedPct);
  if (reported >= 100) return 100;
  return PROGRESS_MILESTONES.find((value) => value > reported) ?? 100;
}

/**
 * Creep toward the next milestone, never backwards and never reaching it.
 * The ceiling is target - 0.5, so the displayed percent cannot equal the next
 * stage's value until the worker actually reports it.
 */
export function creepProgress(current, target, { completed = false, step = CREEP_STEP } = {}) {
  if (completed) return 100;
  const safeCurrent = clampPercent(current);
  const safeTarget = clampPercent(target);
  if (safeTarget <= safeCurrent) return roundOne(safeCurrent);
  const ceiling = Math.max(safeCurrent, Math.min(99.5, safeTarget - 0.5));
  return roundOne(Math.min(ceiling, safeCurrent + step));
}

/**
 * Resolve one polling response into the circle index and the two percentages.
 * Once a job is queued/running, Upload is already complete, so index 0 is never
 * the active circle; Preprocessing (1) is the first active circle.
 */
export function resolvePipelineDisplay({
  reportedPct = 0,
  previousPct = 0,
  stageIndex = 0,
  status = null,
} = {}) {
  const reported = clampPercent(reportedPct);
  const previous = clampPercent(previousPct);
  const mapped = Number.isFinite(Number(stageIndex)) ? Number(stageIndex) : 0;

  if (status === "completed") {
    return { currentIndex: STAGE_COUNT - 1, displayPct: 100, targetPct: 100, completed: true };
  }

  const currentIndex = Math.max(1, Math.min(mapped, STAGE_COUNT - 1));
  const displayPct = Math.max(previous, reported);
  return {
    currentIndex,
    displayPct: roundOne(displayPct),
    targetPct: nextProgressTarget(displayPct),
    completed: false,
  };
}

// Worker percent range each circle covers while it is the current stage.
// Upload (0) is driven by the browser's byte progress, not by the worker.
export const STAGE_PCT_RANGES = [
  [0, 100],
  [0, 30],
  [30, 45],
  [45, 70],
  [70, 85],
  [85, 90],
  [90, 95],
  [95, 100],
];

const STAGE_FILL_CAP = 0.97;

/**
 * Bar fill (0-100) that sits inside the active stage's own slice of the rail
 * (one equal slice per circle). Finished stages are fully filled; the active
 * stage fills only its own slice and never reaches the next slice until the
 * next stage becomes current. The only way to 100 is a completed job.
 */
export function stageAlignedBarPct({
  stageIndex = 0,
  workerPct = 0,
  uploadPct = 0,
  completed = false,
  uploading = false,
} = {}) {
  if (completed) return 100;
  const index = Math.max(0, Math.min(STAGE_COUNT - 1, Math.floor(Number(stageIndex) || 0)));
  let fraction;
  if (uploading || index === 0) {
    fraction = clampPercent(uploadPct) / 100;
  } else {
    const [start, end] = STAGE_PCT_RANGES[index];
    fraction = (clampPercent(workerPct) - start) / (end - start);
  }
  fraction = Math.min(STAGE_FILL_CAP, Math.max(0, fraction));
  return roundOne(((index + fraction) / STAGE_COUNT) * 100);
}

export function stageCircleState(index, { currentIndex = -1, analyzing = false, completed = false } = {}) {
  if (!analyzing) return "idle";
  if (completed) return "done";
  if (index < currentIndex) return "done";
  if (index === currentIndex) return "active";
  return "pending";
}
