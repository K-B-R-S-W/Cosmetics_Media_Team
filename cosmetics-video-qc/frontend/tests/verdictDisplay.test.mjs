import test from "node:test";
import assert from "node:assert/strict";

import {
  VERDICT_DISPLAY,
  VERDICT_TONES,
  verdictDisplay,
  verdictTone,
} from "../src/lib/reportMapping.js";

// P5 ISSUES fix: the backend stores READY / STRATEGIC_REVIEW / NEEDS_FIXES and
// every screen (Analyzer, Dashboard, History) shows it through this ONE helper.
// The stored values never change and nothing here is written back.
test("READY is a green check labelled Passed", () => {
  const view = verdictDisplay("READY");

  // RUN 5n / Part 3: the stored value stays READY; the operator-facing word is
  // "Passed", matching the PDF.
  assert.equal(view.label, "Passed");
  assert.equal(view.tone, "pass");
  assert.equal(view.raw, "READY");
  assert.equal(VERDICT_DISPLAY.READY.label, "Passed");
  assert.equal(verdictTone("pass").color, "var(--pass)");
});

test("STRATEGIC_REVIEW is amber", () => {
  const view = verdictDisplay("STRATEGIC_REVIEW");

  assert.equal(view.label, "Checks suggested");
  assert.equal(view.tone, "warn");
  assert.equal(verdictTone(view.tone).color, "var(--recommended)");
});

test("NEEDS_FIXES is red", () => {
  const view = verdictDisplay("NEEDS_FIXES");

  assert.equal(view.label, "Needs fixes");
  assert.equal(view.tone, "fail");
  assert.equal(verdictTone(view.tone).color, "var(--must-fix)");
});

test("an unknown verdict is neutral grey with its raw text", () => {
  const view = verdictDisplay("SOMETHING_ELSE");

  assert.equal(view.label, "SOMETHING_ELSE");
  assert.equal(view.tone, "neutral");
  assert.equal(view.raw, "SOMETHING_ELSE");
  assert.equal(verdictTone(view.tone).color, "var(--text-secondary)");
  // A missing verdict is never shown as a pass.
  for (const missing of (null, undefined, "", "   ")) {
    const empty = verdictDisplay(missing);
    assert.equal(empty.tone, "neutral");
    assert.equal(empty.label, "unknown");
    assert.equal(empty.raw, null);
  }
});

test("the stored verdict is matched case-insensitively and never rewritten", () => {
  assert.equal(verdictDisplay("ready").label, "Passed");
  assert.equal(verdictDisplay(" needs_fixes ").label, "Needs fixes");
  assert.equal(verdictDisplay("READY").raw, "READY");
  assert.deepEqual(Object.keys(VERDICT_DISPLAY), ["READY", "STRATEGIC_REVIEW", "NEEDS_FIXES"]);
  assert.deepEqual(Object.keys(VERDICT_TONES), ["pass", "warn", "fail", "neutral"]);
});
