/** Frontend/backend constants must not drift. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_COST_PER_RESULT_USD,
  DEFAULT_MIN_VIEWS,
  DEFAULT_RESULTS_CAP,
  DEFAULT_RESULTS_PER_SEED,
  DEFAULT_SPEND_CAP_USD,
  DEFAULT_WINDOW_DAYS,
  HARD_CAP_DAYS,
  PLAY_RESET_DAYS,
  SAVING_BUDGET_SEC,
  SCAN_HARD_TIMEOUT_SEC,
  SCAN_POST_COLLECT_MARGIN_SEC,
  SHORTLIST_WINDOW_DAYS,
  TRENDS_DATASET_DEADLINE_SEC,
  TRENDS_RUN_DEADLINE_SEC,
  estimatedScanCost,
} from "../src/lib/trends/constants.js";
import { RUNNING_SCAN_DEAD_AFTER_MS } from "../src/lib/trends/items.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function backendConstant(name) {
  const source = fs.readFileSync(
    path.join(ROOT, "..", "backend", "trends", "constants.py"),
    "utf8",
  );
  const match = source.match(new RegExp(`^${name}\\s*=\\s*([0-9_]+(?:\\.[0-9]+)?)`, "m"));
  assert.ok(match, `backend constant ${name} not found`);
  return Number(match[1].replaceAll("_", ""));
}

test("scan budgets match the backend", () => {
  assert.equal(DEFAULT_RESULTS_PER_SEED, backendConstant("DEFAULT_RESULTS_PER_SEED"));
  assert.equal(DEFAULT_RESULTS_CAP, backendConstant("DEFAULT_RESULTS_CAP"));
  assert.equal(DEFAULT_SPEND_CAP_USD, backendConstant("DEFAULT_SPEND_CAP_USD"));
  assert.equal(DEFAULT_COST_PER_RESULT_USD, backendConstant("DEFAULT_COST_PER_RESULT_USD"));
});

test("scoring defaults match the backend", () => {
  assert.equal(DEFAULT_WINDOW_DAYS, backendConstant("DEFAULT_WINDOW_DAYS"));
  assert.equal(DEFAULT_MIN_VIEWS, backendConstant("DEFAULT_MIN_VIEWS"));
});

test("retention windows match the backend", () => {
  assert.equal(SHORTLIST_WINDOW_DAYS, backendConstant("SHORTLIST_WINDOW_DAYS"));
  assert.equal(PLAY_RESET_DAYS, backendConstant("PLAY_RESET_DAYS"));
  assert.equal(HARD_CAP_DAYS, backendConstant("HARD_CAP_DAYS"));
});

test("the stale-running rule matches the backend", () => {
  // Hard timeout + margin, the age at which a "running" scan can no longer be
  // executing. The page ignores such a row; the worker reaper closes it.
  const hardTimeout = backendConstant("SCAN_HARD_TIMEOUT_SEC");
  const grace = backendConstant("STALE_RUNNING_SCAN_GRACE_SEC");
  assert.equal(RUNNING_SCAN_DEAD_AFTER_MS, (hardTimeout + grace) * 1000);
  assert.equal(RUNNING_SCAN_DEAD_AFTER_MS, 540_000);
});

test("the scan budgets are one derived set, matching the backend", () => {
  assert.equal(SCAN_HARD_TIMEOUT_SEC, backendConstant("SCAN_HARD_TIMEOUT_SEC"));
  assert.equal(TRENDS_RUN_DEADLINE_SEC, backendConstant("TRENDS_RUN_DEADLINE_SEC"));
  assert.equal(TRENDS_DATASET_DEADLINE_SEC, backendConstant("TRENDS_DATASET_DEADLINE_SEC"));
  assert.equal(SAVING_BUDGET_SEC, backendConstant("SAVING_BUDGET_SEC"));

  // The Python side defines the margin as SCAN_HARD_TIMEOUT_SEC - SAVING_BUDGET_SEC,
  // so both sides must resolve to the same 30 s and the same relations.
  const hardTimeout = backendConstant("SCAN_HARD_TIMEOUT_SEC");
  const savingBudget = backendConstant("SAVING_BUDGET_SEC");
  assert.equal(SCAN_POST_COLLECT_MARGIN_SEC, hardTimeout - savingBudget);
  assert.equal(SCAN_POST_COLLECT_MARGIN_SEC, 30);
  assert.equal(SAVING_BUDGET_SEC, 210);
  assert.ok(TRENDS_RUN_DEADLINE_SEC + TRENDS_DATASET_DEADLINE_SEC < SAVING_BUDGET_SEC);
  assert.ok(SAVING_BUDGET_SEC < SCAN_HARD_TIMEOUT_SEC);
});

test("a scan with no sources estimates exactly $0, never NaN", () => {
  // Deleting every source is reachable from Settings -> Trends sources. The page asks
  // for `min(seedCount * resultsPerSeed, cap)` results; with no seeds that is 0, and
  // the dialog must say $0.000. The old code fell back to the full cap for a zero, so
  // it quoted the price of a scan that could not run.
  const requested = Math.min(0 * DEFAULT_RESULTS_PER_SEED, DEFAULT_RESULTS_CAP);
  assert.equal(requested, 0);
  assert.equal(estimatedScanCost(requested, DEFAULT_COST_PER_RESULT_USD), 0);
  assert.equal(estimatedScanCost(0, DEFAULT_COST_PER_RESULT_USD).toFixed(3), "0.000");

  // And the helper never returns NaN for the degenerate inputs.
  for (const value of [0, null, undefined, "", "abc", Number.NaN]) {
    const result = estimatedScanCost(value, DEFAULT_COST_PER_RESULT_USD);
    assert.equal(Number.isFinite(result), true, `estimatedScanCost(${String(value)})`);
    assert.equal(result, 0, `estimatedScanCost(${String(value)})`);
  }
});
