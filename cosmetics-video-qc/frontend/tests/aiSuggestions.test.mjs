import test from "node:test";
import assert from "node:assert/strict";

import {
  AI_SUGGESTION_LABEL,
  deriveVerdict,
  mapAiSuggestions,
} from "../src/lib/reportMapping.js";

// AI suggestions are shown, but they are NOT measured findings: they must never
// change the verdict, the counts or the forecast lock.

const SUGGESTIONS = {
  status: "ok",
  note: null,
  items: [
    {
      id: "ai-visual-1",
      agent: "visual",
      title: "Possible shadow",
      evidence: "The face is dark at 2.0s.",
      timestamp_start_sec: 2.0,
      timestamp_end_sec: 4.0,
    },
  ],
};

test("suggestions are mapped with their own not-measured label", () => {
  const mapped = mapAiSuggestions(SUGGESTIONS);
  assert.equal(mapped.items.length, 1);
  assert.equal(mapped.items[0].label, AI_SUGGESTION_LABEL);
  assert.equal(mapped.items[0].measured, false);
  assert.equal(mapped.items[0].timestamp, "00:02 - 00:04");
  assert.equal(mapped.items[0].evidence, "The face is dark at 2.0s.");
});

test("a report with suggestions has the same verdict as one without", () => {
  const base = {
    verdict: "NEEDS_FIXES",
    status: "completed",
    mustFixCount: 1,
    checks: { sustained_soft: "unavailable" },
    runAudit: { stages: [] },
  };
  const withSuggestions = { ...base, aiSuggestions: mapAiSuggestions(SUGGESTIONS) };
  assert.deepEqual(deriveVerdict(withSuggestions), deriveVerdict(base));
  assert.equal(deriveVerdict(withSuggestions).label, "Needs fixes");
});

test("a clean report stays Passed when suggestions are present", () => {
  const report = {
    verdict: "READY",
    status: "completed",
    mustFixCount: 0,
    checks: {},
    runAudit: { stages: [] },
    aiSuggestions: mapAiSuggestions(SUGGESTIONS),
  };
  assert.equal(deriveVerdict(report).label, "Passed");
});

test("the did-not-run note is carried without touching the verdict", () => {
  const mapped = mapAiSuggestions({
    status: "did_not_run",
    note: "AI review did not run (timeout)",
    items: [],
  });
  assert.equal(mapped.note, "AI review did not run (timeout)");
  assert.equal(mapped.items.length, 0);
});

test("the audit-only dropped key is ignored without error", () => {
  const mapped = mapAiSuggestions({
    ...SUGGESTIONS,
    dropped: { visual: { camera_move: 2, no_evidence: 1 } },
  });
  assert.deepEqual(Object.keys(mapped).sort(), ["items", "note", "status"]);
  assert.equal(mapped.items.length, 1);
  assert.equal(mapped.items[0].label, AI_SUGGESTION_LABEL);
});

