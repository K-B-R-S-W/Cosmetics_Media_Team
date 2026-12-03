/**
 * The scan progress mapping: one function, mirrored by the backend.
 *
 * backend/trends/progress.py `progress_percent` and
 * frontend/src/lib/trends/progress.js `progressPercent` must agree exactly, or the
 * bar the owner sees would disagree with the row that drives it. A parity test reads
 * the Python constants, like tests/trendsConstants.test.mjs does.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PROGRESS_COLLECTING_CEILING,
  PROGRESS_DONE_PERCENT,
  PROGRESS_SAVING_PERCENT,
  PROGRESS_SCORING_PERCENT,
  SCAN_PROGRESS_POLL_MS,
  SAVING_BUDGET_SEC,
  COVER_POOL_WORKERS,
  SAVE_BATCH_SIZE,
  SCAN_HARD_TIMEOUT_SEC,
  SCAN_HARD_TIMEOUT_MS,
} from "../src/lib/trends/constants.js";
import {
  SCAN_PHASES,
  STALLED_SCAN_MESSAGE,
  elapsedSeconds,
  formatElapsed,
  pastHardDeadline,
  progressPercent,
  scanOutcome,
  scanProgress,
} from "../src/lib/trends/progress.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function backendConstant(name) {
  const source = fs.readFileSync(path.join(ROOT, "..", "backend", "trends", "constants.py"), "utf8");
  const match = source.match(new RegExp(`^${name}\\s*=\\s*([0-9_]+(?:\\.[0-9]+)?)`, "m"));
  assert.ok(match, `backend constant ${name} not found`);
  return Number(match[1].replaceAll("_", ""));
}

test("the phase bands match the backend", () => {
  assert.equal(PROGRESS_COLLECTING_CEILING, backendConstant("PROGRESS_COLLECTING_CEILING"));
  assert.equal(PROGRESS_SCORING_PERCENT, backendConstant("PROGRESS_SCORING_PERCENT"));
  assert.equal(PROGRESS_SAVING_PERCENT, backendConstant("PROGRESS_SAVING_PERCENT"));
  assert.equal(PROGRESS_DONE_PERCENT, backendConstant("PROGRESS_DONE_PERCENT"));
});

test("the saving budget and cover pool match the backend, and the budget beats the hard kill", () => {
  assert.equal(SAVING_BUDGET_SEC, backendConstant("SAVING_BUDGET_SEC"));
  assert.equal(COVER_POOL_WORKERS, backendConstant("COVER_POOL_WORKERS"));
  assert.equal(SAVE_BATCH_SIZE, backendConstant("SAVE_BATCH_SIZE"));
  // The soft budget MUST expire before the process-level hard deadline, otherwise a
  // normal scan is still SIGKILLed mid-save.
  const hardTimeout = backendConstant("SCAN_HARD_TIMEOUT_SEC");
  assert.ok(
    SAVING_BUDGET_SEC < hardTimeout,
    `SAVING_BUDGET_SEC (${SAVING_BUDGET_SEC}) must be below SCAN_HARD_TIMEOUT_SEC (${hardTimeout})`,
  );
  // A bounded pool, small enough not to open dozens of CDN connections.
  assert.ok(COVER_POOL_WORKERS >= 2 && COVER_POOL_WORKERS <= 12);
});

test("the saving band maps saved/total across 90..100 so the bar keeps moving", () => {
  // This is the fix for "Saving 90%" frozen for four minutes.
  assert.equal(progressPercent("saving", { items: 0, expected: 112 }), 90);
  assert.equal(progressPercent("saving", { items: 56, expected: 112 }), 95);
  assert.equal(progressPercent("saving", { items: 112, expected: 112 }), 100);
  // Capped and floored: the saving band can never leave 90..100.
  assert.equal(progressPercent("saving", { items: 999, expected: 112 }), 100);
  // No numbers yet: the floor is a true statement, not a fabricated measurement.
  assert.equal(progressPercent("saving"), PROGRESS_SAVING_PERCENT);
  assert.equal(progressPercent("saving", { items: null, expected: null }), 90);
  assert.equal(progressPercent("saving", { items: 5, expected: 0 }), 90);
});

test("scanProgress renders the real saving count and its own text", () => {
  const state = scanProgress({
    id: "r1",
    status: "running",
    progress_phase: "saving",
    progress_items: 47,
    progress_expected: 112,
  });
  assert.equal(state.phase, "saving");
  assert.equal(state.savedText, "Saved 47 of 112 reels");
  // Collecting keeps its own wording; the two never mix.
  assert.equal(state.collectedText, null);
  assert.equal(state.percent, 90 + Math.round((47 * 10) / 112));
});

test("the progress module stays browser-safe: it must not import the server chain", () => {
  // REGRESSION THIS PREVENTS: progress.js is imported by a CLIENT component. Importing
  // items.js (for SCAN_HARD_TIMEOUT_MS) pulled queue.js -> wakeWorker.js ->
  // node:child_process/fs into the browser bundle, and every Trends page failed to
  // build with "Module not found: Can't resolve 'child_process'".
  const source = fs.readFileSync(path.join(ROOT, "src/lib/trends/progress.js"), "utf8");
  const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual(
    imports.filter((specifier) => !specifier.startsWith("./")),
    [],
    "progress.js must import only local, dependency-free modules",
  );
  for (const forbidden of ["./items.js", "./queue.js", "./jobs.js", "node:", "crypto"]) {
    assert.equal(
      imports.some((specifier) => specifier.includes(forbidden)),
      false,
      `progress.js must not import ${forbidden}`,
    );
  }
  // And the constant it needs lives in constants.js, which has no imports at all.
  const constants = fs.readFileSync(path.join(ROOT, "src/lib/trends/constants.js"), "utf8");
  assert.equal(
    /^\s*import\s/m.test(constants),
    false,
    "constants.js must stay dependency-free so a client module can import it",
  );
  assert.match(constants, /export const SCAN_HARD_TIMEOUT_MS/);
});

test("the hard timeout is still mirrored by the backend", () => {
  // SCAN_HARD_TIMEOUT_MS now comes from constants.js; it must not drift either.
  assert.equal(SCAN_HARD_TIMEOUT_SEC, backendConstant("SCAN_HARD_TIMEOUT_SEC"));
  assert.equal(SCAN_HARD_TIMEOUT_MS, SCAN_HARD_TIMEOUT_SEC * 1000);
});

test("a scan past the hard deadline is reported as stalled, not scanning", () => {
  const started = "2026-12-02T22:13:49Z";
  const now = Date.parse("2026-12-02T22:18:00Z"); // 251 s later, past 240 s
  const row = { id: "r1", status: "running", started_at: started, progress_phase: "saving" };
  assert.equal(pastHardDeadline(row, now), true);
  assert.match(STALLED_SCAN_MESSAGE, /worker stopped before finishing/i);
  assert.match(STALLED_SCAN_MESSAGE, /closed automatically/i);
  // Inside the deadline it is NOT stalled, whatever the phase.
  assert.equal(pastHardDeadline(row, Date.parse("2026-12-02T22:14:30Z")), false);
  // A queued row has not started, and a finished row is not running.
  assert.equal(pastHardDeadline({ status: "queued", created_at: started }, now), false);
  assert.equal(pastHardDeadline({ status: "succeeded", started_at: started }, now), false);
});

test("the poll interval is the documented 3 s", () => {
  // A1: "Poll status every 3 s while a scan is active".
  assert.equal(SCAN_PROGRESS_POLL_MS, 3000);
});

test("a phase with no real number has NO percentage", () => {
  // Never a fake 0%: the card draws an indeterminate bar instead.
  assert.equal(progressPercent("queued"), null);
  assert.equal(progressPercent("starting"), null);
  assert.equal(progressPercent(null), null);
  assert.equal(progressPercent(""), null);
  assert.equal(progressPercent("weird"), null);
});

test("collecting maps the real count onto the band and caps it", () => {
  assert.equal(progressPercent("collecting", { items: 0, expected: 120 }), 0);
  assert.equal(progressPercent("collecting", { items: 30, expected: 120 }), 20);
  assert.equal(progressPercent("collecting", { items: 60, expected: 120 }), 40);
  assert.equal(progressPercent("collecting", { items: 120, expected: 120 }), PROGRESS_COLLECTING_CEILING);
  // The actor may over-deliver; the band must still hold.
  assert.equal(progressPercent("collecting", { items: 999, expected: 120 }), PROGRESS_COLLECTING_CEILING);
});

test("collecting is indeterminate without a real denominator or numerator", () => {
  assert.equal(progressPercent("collecting", { items: 10, expected: 0 }), null);
  assert.equal(progressPercent("collecting", { items: 10, expected: null }), null);
  assert.equal(progressPercent("collecting", { items: null, expected: 120 }), null);
  assert.equal(progressPercent("collecting", { items: "n/a", expected: 120 }), null);
  assert.equal(progressPercent("collecting", { items: -1, expected: 120 }), null);
});

test("the fixed phases are the documented percentages", () => {
  assert.equal(progressPercent("scoring"), 80);
  assert.equal(progressPercent("saving"), 90);
  assert.equal(progressPercent("done"), 100);
});

test("scanProgress renders a queued row as Queued with no percentage", () => {
  const state = scanProgress({ id: "r1", status: "queued" });
  assert.equal(state.phase, "queued");
  assert.equal(state.label, "Queued");
  assert.equal(state.percent, null);
  assert.equal(state.indeterminate, true);
  assert.equal(state.steps[0].state, "current");
});

test("scanProgress follows the worker's real phase and count", () => {
  const state = scanProgress({
    id: "r1",
    status: "running",
    progress_phase: "collecting",
    progress_items: 47,
    progress_expected: 120,
    progress_updated_at: "2026-12-02T09:00:03Z",
  });
  assert.equal(state.phase, "collecting");
  assert.equal(state.percent, 31); // round(47*80/120)
  assert.equal(state.indeterminate, false);
  assert.equal(state.collectedText, "Collected 47 of up to 120 reels");
  const current = state.steps.find((step) => step.state === "current");
  assert.equal(current.key, "collecting");
});

test("a running row with no progress columns is indeterminate, not 0%", () => {
  // An older worker, or a database without migration 054.
  const state = scanProgress({ id: "r1", status: "running" });
  assert.equal(state.phase, "starting");
  assert.equal(state.percent, null);
  assert.equal(state.indeterminate, true);
  assert.equal(state.collectedText, null);
});

test("an unknown stored phase falls back to the starting step", () => {
  const state = scanProgress({ id: "r1", status: "running", progress_phase: "teleporting" });
  assert.equal(state.phase, "starting");
});

test("the stepper marks earlier steps done and later steps todo", () => {
  const state = scanProgress({ id: "r1", status: "running", progress_phase: "saving" });
  const byKey = Object.fromEntries(state.steps.map((step) => [step.key, step.state]));
  assert.equal(byKey.queued, "done");
  assert.equal(byKey.starting, "done");
  assert.equal(byKey.collecting, "done");
  assert.equal(byKey.scoring, "done");
  assert.equal(byKey.saving, "current");
  assert.equal(byKey.done, "todo");
  // The stepper covers exactly the six documented steps.
  assert.deepEqual(
    SCAN_PHASES.map((step) => step.label),
    ["Queued", "Starting worker", "Collecting", "Scoring", "Saving", "Done"],
  );
});

test("nothing is active when the row is null", () => {
  assert.equal(scanProgress(null), null);
  assert.equal(scanProgress(undefined), null);
});

test("elapsed time is measured from the row and formatted", () => {
  const started = "2026-12-02T09:00:00Z";
  const now = Date.parse("2026-12-02T09:00:42Z");
  assert.equal(elapsedSeconds({ status: "running", started_at: started }, now), 42);
  // A run without started_at falls back to created_at (a CLI run writes no started_at).
  assert.equal(elapsedSeconds({ status: "running", created_at: started }, now), 42);
  assert.equal(elapsedSeconds({ status: "running" }, now), null);
  // A QUEUED row has not started: no elapsed line, even if created_at is old.
  assert.equal(elapsedSeconds({ status: "queued", created_at: started }, now), null);
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(42), "0:42");
  assert.equal(formatElapsed(67), "1:07");
  assert.equal(formatElapsed(723), "12:03");
  assert.equal(formatElapsed(3723), "1:02:03");
  assert.equal(formatElapsed(null), null);
});

test("a success reports the REAL kept count, and says 'Scan finished' without one", () => {
  const withCount = scanOutcome({ status: "succeeded", items_kept: 12 });
  assert.equal(withCount.sentence, "12 new reels are in Latest Trends.");
  assert.equal(withCount.tone, "succeeded");
  assert.equal(withCount.title, "Scan complete");

  const singular = scanOutcome({ status: "succeeded", items_kept: 1 });
  assert.equal(singular.sentence, "1 new reel is in Latest Trends.");

  // The row keeps `items_kept` even when nothing new was inserted, so the count is
  // the honest one. No known number at all -> the plain sentence, never "0 new".
  const zero = scanOutcome({ status: "succeeded", items_kept: 0 });
  assert.equal(zero.sentence, "The scan finished with no new reels.");

  const unknown = scanOutcome({ status: "succeeded" });
  assert.equal(unknown.sentence, "Scan finished.");
  assert.equal(unknown.tone, "succeeded");
});

test("a failed or cancelled scan maps to human copy and keeps the raw reason", () => {
  const failed = scanOutcome({ status: "failed", error_msg: "Apify run ended TIMED-OUT" });
  assert.equal(failed.tone, "failed");
  assert.equal(failed.title, "Scan failed");
  assert.match(failed.sentence, /TikTok took too long/);
  assert.equal(failed.raw, "Apify run ended TIMED-OUT");

  const cancelled = scanOutcome({ status: "cancelled", error_msg: "The scan was cancelled by the owner." });
  assert.equal(cancelled.tone, "cancelled");
  assert.equal(cancelled.title, "Scan cancelled");
  assert.equal(cancelled.sentence, "The scan was cancelled before it finished.");
  assert.match(cancelled.raw, /owner/);

  // A failed run with no message still says something true.
  assert.match(scanOutcome({ status: "failed" }).sentence, /did not finish/);

  // A still-running row has no outcome to report.
  assert.equal(scanOutcome({ status: "running" }), null);
  assert.equal(scanOutcome(null), null);
});
