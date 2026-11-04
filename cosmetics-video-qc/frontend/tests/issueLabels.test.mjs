import test from "node:test";
import assert from "node:assert/strict";

import {
  NO_ISSUES_TEXT,
  SEVERITY_LABELS,
  mapAudioLoudness,
  mapAudioTruePeak,
  mapFindingRow,
  severityLabel,
  shouldShowCtaVerdict,
  visibleIssues,
} from "../src/lib/reportMapping.js";

// P5 STEP 3: labels are display only — must_fix shows as FIX, recommended as
// CHECK, and "strategic" is not shown. The stored value never changes.
test("severityLabel maps must_fix to FIX and recommended to CHECK", () => {
  assert.equal(severityLabel("MUST_FIX"), "FIX");
  assert.equal(severityLabel("must_fix"), "FIX");
  assert.equal(severityLabel("RECOMMENDED"), "CHECK");
  assert.equal(SEVERITY_LABELS.MUST_FIX, "FIX");
  assert.equal(SEVERITY_LABELS.RECOMMENDED, "CHECK");
});

test("severityLabel shows nothing for strategic or an unknown severity", () => {
  assert.equal(severityLabel("STRATEGIC"), null);
  assert.equal(severityLabel("strategic"), null);
  assert.equal(severityLabel("SOMETHING_ELSE"), null);
  assert.equal(severityLabel(null), null);
});

test("visibleIssues keeps FIX and CHECK and hides everything else", () => {
  const findings = [
    { id: "1", severity: "MUST_FIX" },
    { id: "2", severity: "RECOMMENDED" },
    { id: "3", severity: "STRATEGIC" },
    { id: "4", severity: "weird" },
  ];
  assert.deepEqual(visibleIssues(findings).map((f) => f.id), ["1", "2"]);
  assert.deepEqual(visibleIssues(null), []);
  assert.deepEqual(visibleIssues(undefined), []);
});

test("the empty state is the same sentence the PDF uses", () => {
  assert.equal(NO_ISSUES_TEXT, "No actionable QC issues detected.");
});

test("mapFindingRow keeps the stored severity and adds the display label", () => {
  const row = mapFindingRow({ severity: "MUST_FIX", title: "Hard clipping detected" }, 0);
  assert.equal(row.severity, "MUST_FIX");
  assert.equal(row.severityLabel, "FIX");

  const strategic = mapFindingRow({ severity: "STRATEGIC", title: "Try a trend" }, 1);
  assert.equal(strategic.severity, "STRATEGIC");
  assert.equal(strategic.severityLabel, null);
});

// P5 STEP 1: the CTA verdict card is only shown next to a CTA finding. With the
// AI finders off there is no CTA finding, so no card.
test("the CTA verdict card needs both a verdict and a CTA finding", () => {
  const verdict = { verdict: "missing", conflict: false, sources: [], confidence: 0.8 };
  const ctaFinding = { title: "Missing CTA", description: "The video never asks the viewer to act." };
  const other = { title: "Black frames", description: "Black frames run from 20.0 s to 21.5 s." };

  assert.equal(shouldShowCtaVerdict(ctaFinding, verdict), true);
  assert.equal(shouldShowCtaVerdict({ title: "Call to action unclear" }, verdict), true);
  assert.equal(shouldShowCtaVerdict(other, verdict), false);
  assert.equal(shouldShowCtaVerdict(ctaFinding, null), false);
  assert.equal(shouldShowCtaVerdict(null, verdict), false);
});

// P5 ISSUES fix: the issue the gate serialized is a plain dict after the JSON
// round-trip (no type is required), and the Analyzer still shows it.
test("a saved QC issue survives the JSON round-trip and stays visible", () => {
  const saved = {
    source: "qc_check",
    check_id: "black_frames",
    title: "Black frames",
    severity: "MUST_FIX",
    category: "visual",
    description: "Black frames run from 20.0 s to 21.5 s (1.5 s), over the 1.0 s limit.",
    timestamp_start: 20.0,
    timestamp_end: 21.5,
    evidence: { status: "measured", values: { seconds: 1.5, min_seconds: 1.0 } },
  };
  const reloaded = JSON.parse(JSON.stringify(saved));

  const row = mapFindingRow(reloaded, 0);

  assert.equal(row.severity, "MUST_FIX");
  assert.equal(row.severityLabel, "FIX");
  assert.equal(row.timestamp, "00:20 - 00:21");
  assert.deepEqual(visibleIssues([row]).map((item) => item.title), ["Black frames"]);
});

// P5 ISSUES fix: the true peak is measured but no longer an issue
// (true_peak_headroom is disabled), so it is shown in the Analyzer details.
test("mapAudioTruePeak reads the measured dBTP and never invents one", () => {
  assert.equal(mapAudioTruePeak({ true_peak_dbtp: 0.2 }), 0.2);
  assert.equal(mapAudioTruePeak({ loudness: { true_peak_dbtp: -1.4 } }), -1.4);
  assert.equal(mapAudioTruePeak({ true_peak_dbtp: null }), null);
  assert.equal(mapAudioTruePeak({ true_peak_dbtp: "not measured" }), null);
  assert.equal(mapAudioTruePeak({}), null);
  assert.equal(mapAudioTruePeak(null), null);
  assert.equal(mapAudioLoudness({ lufs_integrated: -16.4 }), -16.4);
  assert.equal(mapAudioLoudness({}), null);
});
