import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checksDidNotRunNote, deriveVerdict } from "../src/lib/reportMapping.js";
import { mapHistoryRow } from "../src/lib/historyList.js";

// RUN 5n / Step 2: the JavaScript mirror of backend/tests/test_verdict_parity.py.
// Both sides read shared/verdict_cases.json, so the PDF and the app cannot drift
// apart again (they disagreed on job 91a3b5be: detail said "Incomplete review",
// History said "Needs fixes").

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = JSON.parse(
  fs.readFileSync(path.join(HERE, "..", "..", "shared", "verdict_cases.json"), "utf8"),
);

// The app shows "unknown" for a verdict it does not have, while the PDF's
// zero-fix wording is "No issues found". A missing stored verdict is honestly
// "unknown" in the app, never an invented pass, so that case is normalised here
// rather than asserted as equal.
const APP_LABEL = {
  "No issues found": "Ready",
};
const MISSING_VERDICT_CASES = new Set(["old_report_without_checks"]);

function reportOf(entry) {
  const artifacts = entry.report.full_report_json.artifacts || {};
  const items = (artifacts.findings || {}).items || [];
  return {
    verdict: (artifacts.findings || {}).verdict || null,
    status: entry.report.status,
    checks: artifacts.checks && typeof artifacts.checks === "object" ? artifacts.checks : undefined,
    mustFixCount: items.filter((item) => String(item.severity || "").toUpperCase() === "MUST_FIX").length,
    runAudit: { stages: [] },
  };
}

for (const entry of CASES) {
  const expectedLabel = MISSING_VERDICT_CASES.has(entry.name)
    // No stored verdict and no check data: the app says "unknown" on purpose.
    ? "unknown"
    : APP_LABEL[entry.expectedLabel] || entry.expectedLabel;

  test(`detail surface: ${entry.name}`, () => {
    const view = deriveVerdict(reportOf(entry));
    assert.equal(view.label, expectedLabel, entry.name);
    if (MISSING_VERDICT_CASES.has(entry.name)) {
      // Never a pass, and never a made-up verdict.
      assert.equal(view.tone, "neutral", entry.name);
    }
  });

  test(`history surface matches detail: ${entry.name}`, () => {
    // The History row carries the SAME inputs through the JSON projection.
    const report = reportOf(entry);
    const row = mapHistoryRow({
      id: "r",
      verdict: report.verdict,
      status: entry.report.status,
      must_fix_count: report.mustFixCount,
      checks: report.checks,
    });
    assert.equal(row.verdictView.label, expectedLabel, entry.name);
    assert.equal(row.verdictView.label, deriveVerdict(report).label, entry.name);
  });

  test(`the did-not-run note is separate: ${entry.name}`, () => {
    const report = reportOf(entry);
    const note = checksDidNotRunNote(report);
    if (entry.expectedChecksDidNotRun === 0) {
      assert.equal(note, null, entry.name);
      return;
    }
    assert.ok(note, `${entry.name}: expected a note`);
    assert.match(note, new RegExp(`^${entry.expectedChecksDidNotRun} check`), entry.name);
    assert.ok(note.includes(entry.expectedNoteContains), `${entry.name}: ${note}`);
    // The note never replaces the verdict.
    assert.doesNotMatch(deriveVerdict(report).label, /did not run/i);
  });
}

test("the real job now reads Needs fixes in the app, with the gap as a note", () => {
  const entry = CASES.find((c) => c.name === "job_91a3b5be_replay");
  const report = reportOf(entry);
  const view = deriveVerdict(report);
  assert.equal(view.label, "Needs fixes");
  assert.equal(view.tone, "fail");
  assert.equal(view.incomplete, true);
  assert.equal(checksDidNotRunNote(report), "1 check did not run (Sustained soft focus)");
});

test("an old report without check data falls back to the stored verdict", () => {
  const row = mapHistoryRow({
    id: "old",
    verdict: "NEEDS_FIXES",
    status: "completed",
    must_fix_count: 2,
  });
  assert.equal(row.verdictView.label, "Needs fixes");

  const ready = mapHistoryRow({ id: "old2", verdict: "READY", status: "completed" });
  assert.equal(ready.verdictView.label, "Ready");
  assert.equal(ready.verdictView.incomplete, false);
});
