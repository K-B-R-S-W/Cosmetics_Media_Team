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
  SHORTLIST_WINDOW_DAYS,
} from "../src/lib/trends/constants.js";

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
