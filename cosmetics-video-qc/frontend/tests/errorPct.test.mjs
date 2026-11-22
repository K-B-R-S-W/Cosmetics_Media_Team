import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { errorPct, errorPctForCheckpoint, withinPredictedRange } from "../src/lib/errorPct.js";

// RUN 2 / W6. Same fixture as backend/tests/test_error_pct.py. If these two ever
// disagree, the UI and the stored calibration would report different errors.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "..", "..", "shared", "error_pct_cases.json");
const CASES = JSON.parse(fs.readFileSync(FIXTURE, "utf8")).cases;

test("the shared fixture is the one the backend reads", () => {
  assert.equal(CASES.length, 10);
  assert.ok(fs.existsSync(FIXTURE));
});

for (const [index, item] of CASES.entries()) {
  test(`case ${index}: actual=${item.actual} p50=${item.p50} -> ${item.error}`, () => {
    assert.equal(errorPct(item.actual, item.p50), item.error);
    assert.equal(withinPredictedRange(item.actual, item.p25, item.p75), item.within);
  });
}

test("p50 wins over the p25/p75 midpoint", () => {
  assert.equal(errorPctForCheckpoint(1500, 500, 0, 2000), 200);
  assert.equal(errorPctForCheckpoint(1500, null, 0, 2000), 50);
});

test("a missing p50 falls back to the midpoint", () => {
  assert.equal(errorPctForCheckpoint(1200, null, 800, 1400), errorPct(1200, 1100));
  assert.equal(errorPctForCheckpoint(1200, null, null, null), 0);
});

test("non-numeric and non-positive inputs are safe", () => {
  assert.equal(errorPct("abc", 1000), 0);
  assert.equal(errorPct(1200, 0), 0);
  assert.equal(errorPct(1200, -5), 0);
  assert.equal(errorPct(null, null), 0);
});

test("one decimal, half away from zero", () => {
  assert.equal(errorPct(2, 3), 33.3);
  assert.equal(errorPct(100, 150), 33.3);
});

test("the checkpoints route uses the shared helper", () => {
  const source = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "api", "prediction", "checkpoints", "route.js"),
    "utf8",
  );
  assert.match(source, /from "@\/lib\/errorPct"/);
  assert.doesNotMatch(source, /Math\.round\(\(Math\.abs\(diff\)/, "the old inline formula must be gone");
});
