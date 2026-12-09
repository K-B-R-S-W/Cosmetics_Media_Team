import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

test("a merged suggestion says which reviewers flagged it", () => {
  const mapped = mapAiSuggestions({
    ...SUGGESTIONS,
    items: [{
      ...SUGGESTIONS.items[0],
      also_flagged_by: ["brand"],
    }],
  });
  assert.equal(mapped.items.length, 1);
  assert.equal(mapped.items[0].agent, "visual");
  assert.deepEqual(mapped.items[0].alsoFlaggedBy, ["brand"]);
  assert.equal(mapped.items[0].agentLabel, "visual + brand");
});

test("a single-reviewer suggestion keeps its agent label", () => {
  const mapped = mapAiSuggestions(SUGGESTIONS);
  assert.deepEqual(mapped.items[0].alsoFlaggedBy, []);
  assert.equal(mapped.items[0].agentLabel, "visual");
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

test("the label is the fixed constant, never the stored one", () => {
  assert.equal(AI_SUGGESTION_LABEL, "AI suggestion");
  const mapped = mapAiSuggestions({
    ...SUGGESTIONS,
    items: [{ ...SUGGESTIONS.items[0], label: "AI suggestion (not measured)" }],
  });
  assert.equal(mapped.items[0].label, "AI suggestion");
  assert.ok(!JSON.stringify(mapped).includes("not measured"));
});

test("the detail page renders the AI label from the constant", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = fs.readFileSync(
    path.join(here, "..", "src", "app", "analyzer", "page.jsx"),
    "utf8",
  );
  const start = source.indexOf('data-testid="ai-suggestions"');
  const end = source.indexOf('data-testid="timeline-card"', start);
  assert.ok(start > 0 && end > start, "AI suggestions section is present below findings");
  const section = source.slice(start, end);
  assert.ok(section.includes(">AI suggestions<"));
  assert.ok(section.includes("{AI_SUGGESTION_LABEL}"));
  assert.ok(!section.includes("(not measured)"), "old AI wording is gone");
  assert.ok(
    source.includes("These are AI-written suggestions, not measured checks."),
    "the explanation sentence is still there",
  );
  assert.ok(
    section.includes("Must fix / To check"),
    "note refers to Must fix / To check instead of FIX/CHECK",
  );
});

