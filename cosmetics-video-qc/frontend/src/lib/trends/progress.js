/**
 * The real progress of a running Trends scan, from the trend_runs row.
 *
 * The banner used to be one sentence. It now shows a phase stepper and a bar driven
 * by REAL numbers only:
 *
 *   collecting  items / progress_expected, scaled onto 0..80 and capped
 *   scoring     80
 *   saving      90
 *   done        100
 *
 * A phase with no number (`starting`, or `collecting` before the first count, or a
 * run whose migration is not applied yet) yields `percent: null`, and the card shows
 * an INDETERMINATE bar labelled with the real state. It must never draw a fake 0%.
 *
 * The mapping is the SAME one backend/trends/progress.py uses; a parity test pins the
 * two so the two sides cannot drift.
 */

import {
  PROGRESS_COLLECTING_CEILING,
  PROGRESS_DONE_PERCENT,
  PROGRESS_SAVING_PERCENT,
  PROGRESS_SCORING_PERCENT,
  SCAN_HARD_TIMEOUT_MS,
} from "./constants.js";

/** The stepper, in order. `key` is the stored phase; `label` is what a person reads. */
export const SCAN_PHASES = [
  { key: "queued", label: "Queued" },
  { key: "starting", label: "Starting worker" },
  { key: "collecting", label: "Collecting" },
  { key: "scoring", label: "Scoring" },
  { key: "saving", label: "Saving" },
  { key: "done", label: "Done" },
];

const PHASE_INDEX = Object.fromEntries(
  SCAN_PHASES.map((phase, index) => [phase.key, index]),
);

/** Every phase the backend can write. `queued` is the page's own pre-start state. */
export const KNOWN_PHASES = new Set(SCAN_PHASES.map((phase) => phase.key));

/**
 * The bar's percentage for one phase, or null when it cannot be known.
 *
 * Two bands MOVE on real numbers, mirroring backend/trends/progress.py exactly:
 *
 *   collecting  items/expected scaled onto 0..PROGRESS_COLLECTING_CEILING, capped
 *   saving      saved/total mapped across PROGRESS_SAVING_PERCENT..PROGRESS_DONE_PERCENT
 *               (90..100), so the save no longer freezes the bar at 90
 *
 * `saving` with no numbers sits at the 90 floor, which is a true statement ("saving
 * has started, nothing written yet"), not a fabricated measurement.
 */
export function progressPercent(phase, { items = null, expected = null } = {}) {
  if (phase === "collecting") {
    // `Number(null)` is 0, which would silently turn "no denominator" into a real
    // 0% bar. The guard has to reject null before any numeric coercion.
    if (items === null || items === undefined || expected === null || expected === undefined) {
      return null;
    }
    const have = Number(items);
    const want = Number(expected);
    if (!Number.isFinite(have) || !Number.isFinite(want)) return null;
    if (want <= 0 || have < 0) return null;
    const scaled = Math.round((have * PROGRESS_COLLECTING_CEILING) / want);
    return Math.max(0, Math.min(PROGRESS_COLLECTING_CEILING, scaled));
  }
  if (phase === "saving") {
    const saved = toCount(items);
    const total = toCount(expected);
    if (saved === null || total === null || total <= 0) return PROGRESS_SAVING_PERCENT;
    const span = PROGRESS_DONE_PERCENT - PROGRESS_SAVING_PERCENT;
    const mapped = PROGRESS_SAVING_PERCENT + Math.round((saved * span) / total);
    return Math.max(PROGRESS_SAVING_PERCENT, Math.min(PROGRESS_DONE_PERCENT, mapped));
  }
  if (phase === "scoring") return PROGRESS_SCORING_PERCENT;
  if (phase === "done") return PROGRESS_DONE_PERCENT;
  return null;
}

/**
 * The whole card state for one active scan, from real row fields only.
 *
 * `active` is the trend_runs row (or null). The returned object always has a
 * `phase`, a `label`, `percent` (number or null) and `indeterminate`; a caller can
 * render it without guessing anything.
 *
 * The phase is the row's `status` for a queued/running scan, upgraded to
 * `progress_phase` once the worker has written one. An older worker (no phase yet, or
 * a database without migration 054) therefore still renders, with an indeterminate
 * bar and the honest state word.
 */
export function scanProgress(active) {
  if (!active) return null;

  const status = String(active.status || "").toLowerCase();
  const stored = String(active.progress_phase || "").toLowerCase();

  // A queued row has not reached the worker yet, whatever a stale phase says.
  let phase;
  if (status === "queued") phase = "queued";
  else if (stored && KNOWN_PHASES.has(stored)) phase = stored;
  else phase = "starting";

  const items = toCount(active.progress_items);
  const expected = toCount(active.progress_expected);
  const percent = progressPercent(phase, { items, expected });
  const label = phaseLabel(phase);
  const stepIndex = PHASE_INDEX[phase] ?? 0;

  return {
    phase,
    label,
    stepIndex,
    steps: SCAN_PHASES.map((entry, index) => ({
      key: entry.key,
      label: entry.label,
      state: index < stepIndex ? "done" : index === stepIndex ? "current" : "todo",
    })),
    items,
    expected,
    percent,
    indeterminate: percent === null,
    // The real words for the current phase.
    collectedText:
      phase === "collecting" && items !== null && expected !== null && expected > 0
        ? `Collected ${items} of up to ${expected} reels`
        : null,
    savedText:
      phase === "saving" && items !== null && expected !== null && expected > 0
        ? `Saved ${items} of ${expected} reels`
        : null,
    updatedAt: active.progress_updated_at || null,
  };
}

/**
 * Whether this scan has outlived the worker's hard deadline.
 *
 * Past `SCAN_HARD_TIMEOUT_SEC` a still-"running" row cannot be executing: the process
 * is killed at the deadline. Combined with a stale worker heartbeat, the card can say
 * so instead of claiming the worker is scanning.
 */
export function pastHardDeadline(active, now = Date.now()) {
  if (!active) return false;
  if (String(active.status || "") !== "running") return false;
  const started = Date.parse(String(active.started_at || active.created_at || ""));
  if (!Number.isFinite(started)) return false;
  return now - started > SCAN_HARD_TIMEOUT_MS;
}

/** The sentence shown when a scan outlived the deadline and its worker is gone. */
export const STALLED_SCAN_MESSAGE =
  "The worker stopped before finishing - this scan will be closed automatically.";

/** "47 of up to 120 reels" for the collecting phase, else null. */
export function phaseLabel(phase) {
  const entry = SCAN_PHASES.find((candidate) => candidate.key === phase);
  return entry ? entry.label : "Working";
}

/**
 * Elapsed seconds between a row's started_at (or created_at) and now.
 *
 * A QUEUED row has not started, so it has no elapsed time: showing the age of a
 * stuck queue row as "54:06:57 elapsed" would be a lie about work in progress. A
 * value that is not a finite number of seconds also gives null, and the card simply
 * omits the line.
 */
export function elapsedSeconds(active, now = Date.now()) {
  if (!active) return null;
  if (String(active.status || "") === "queued") return null;
  const started = Date.parse(String(active.started_at || active.created_at || ""));
  if (!Number.isFinite(started)) return null;
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return Number.isFinite(seconds) ? seconds : null;
}

/** "0:42" / "1:07" / "12:03" for the elapsed line. */
export function formatElapsed(seconds) {
  // `Number(null)` is 0, which would print "0:00" for an unknown start time.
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

/**
 * The one-line outcome after a scan stops being active.
 *
 * A failed/cancelled run shows its real `error_msg`; a success shows the real kept
 * count when the row carries one, and "Scan finished" when it does not. No number is
 * ever invented.
 */
export function scanOutcome(run) {
  if (!run) return null;
  const status = String(run.status || "").toLowerCase();

  if (status === "succeeded" || status === "partial") {
    const kept = toCount(run.items_kept);
    const found = toCount(run.items_found);
    const count = kept !== null ? kept : found;
    // A succeeded run can still carry an explanation in error_msg: a collection
    // deadline ("Collected 97 of 120 reels before the time limit") or a saving
    // budget stop. Show it plainly instead of hiding it behind "Done".
    const note = String(run.error_msg || "").trim();
    const text = count !== null && count > 0
      ? `Done - ${count} ${count === 1 ? "new reel" : "new reels"}`
      : "Scan finished";
    return {
      tone: "ok",
      title: "Done",
      text: note ? `${text}. ${note}` : text,
    };
  }

  if (status === "failed" || status === "cancelled") {
    const message = String(run.error_msg || "").trim();
    return {
      tone: "warn",
      title: status === "cancelled" ? "Scan cancelled" : "Scan failed",
      text: message || (status === "cancelled" ? "The scan was cancelled." : "The scan did not finish."),
    };
  }

  return null;
}

function toCount(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.floor(number);
}
