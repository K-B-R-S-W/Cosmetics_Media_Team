import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { OPTIONAL_CHECKS, OPTIONAL_CHECK_IDS, normalizeOptionalChecks } from "../src/lib/optionalChecks.js";

// RUN 2 / W8. The API must never let a crafted payload enable an arbitrary check,
// and "no selection" must mean "nothing changes", not "everything on".

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("the allow-list is exactly the two certified checks", () => {
  assert.deepEqual(OPTIONAL_CHECK_IDS, ["true_peak_headroom", "duration_limit"]);
  assert.equal(OPTIONAL_CHECKS.length, 2);
  for (const check of OPTIONAL_CHECKS) {
    assert.ok(check.label);
    assert.ok(check.hint);
  }
});

test("the list matches the backend allow-list", () => {
  const backend = fs.readFileSync(
    path.resolve(HERE, "..", "..", "backend", "preprocessor", "qc_checks.py"),
    "utf8",
  );
  const match = backend.match(/OPTIONAL_CHECKS[^=]*=\s*\(([^)]+)\)/);
  assert.ok(match, "the backend must declare OPTIONAL_CHECKS");
  const ids = [...match[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, OPTIONAL_CHECK_IDS);
});

test("no selection is null, not an empty lock-in", () => {
  assert.equal(normalizeOptionalChecks(undefined), null);
  assert.equal(normalizeOptionalChecks(null), null);
});

test("a selection keeps only the allow-listed ids", () => {
  assert.deepEqual(normalizeOptionalChecks(["true_peak_headroom"]), ["true_peak_headroom"]);
  assert.deepEqual(
    normalizeOptionalChecks(["duration_limit", "true_peak_headroom"]),
    ["true_peak_headroom", "duration_limit"],
  );
});

test("an unknown id is dropped, never enabled", () => {
  assert.deepEqual(normalizeOptionalChecks(["resolution", "hard_clipping"]), []);
  assert.deepEqual(normalizeOptionalChecks(["nope", "duration_limit"]), ["duration_limit"]);
});

test("a comma-separated string and junk input are handled", () => {
  assert.deepEqual(normalizeOptionalChecks("true_peak_headroom,duration_limit"), [
    "true_peak_headroom",
    "duration_limit",
  ]);
  assert.deepEqual(normalizeOptionalChecks(42), []);
});

test("the submit route stores the selection and validates it", () => {
  const source = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "api", "analyze", "route.js"),
    "utf8",
  );
  assert.match(source, /normalizeOptionalChecks/);
  assert.match(source, /optional_checks: optionalChecks/);
  assert.match(source, /optionalChecks === null \? null/);
});

test("the analyzer exposes the selector and sends the selection", () => {
  const source = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "analyzer", "page.jsx"),
    "utf8",
  );
  assert.match(source, /data-testid="optional-checks"/);
  assert.match(source, /optionalChecks,/);
  assert.match(source, /OPTIONAL_CHECK_IDS\.filter/);
});
