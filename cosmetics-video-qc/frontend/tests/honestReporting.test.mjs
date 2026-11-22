import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  degradedStageCount,
  unavailableCheckCount,
  mapRunAudit,
} from "../src/lib/reportMapping.js";

// RUN 4 / Step 5. The log showed 5 unavailable checks while the UI said 2, because
// the count came from degraded STAGES. It now comes from findings.checks.

const HERE = path.dirname(fileURLToPath(import.meta.url));

const CHECKS_FIVE_UNAVAILABLE = {
  resolution: "measured",
  loudness_range: "measured",
  sustained_soft: "unavailable",
  hard_clipping: "unavailable",
  black_frames: "unavailable",
  duration_limit: "disabled",
  true_peak_headroom: "disabled",
};

test("the count is the number of unavailable checks, not stages", () => {
  const report = { checks: CHECKS_FIVE_UNAVAILABLE, runAudit: { stages: [] } };
  assert.equal(unavailableCheckCount(report), 3);
  assert.equal(degradedStageCount(report), 3);
});

test("five unavailable checks count as five", () => {
  const checks = {};
  for (let i = 0; i < 5; i += 1) checks[`check_${i}`] = "unavailable";
  checks.resolution = "measured";
  assert.equal(unavailableCheckCount({ checks }), 5);
});

test("disabled checks are not counted as did-not-run", () => {
  assert.equal(
    unavailableCheckCount({ checks: { duration_limit: "disabled", true_peak_headroom: "disabled" } }),
    0,
  );
});

test("an older report without checks falls back to stages", () => {
  const report = {
    runAudit: {
      stages: [
        { stage: "ocr", status: "failed" },
        { stage: "qc_checks", status: "degraded" },
      ],
    },
  };
  assert.equal(unavailableCheckCount(report), 2);
});

test("a run audit records provider, endpoint and skip reason", () => {
  const audit = mapRunAudit({
    started_at: "a",
    finished_at: "b",
    stages: {
      classification: {
        model: "gemini-3.1-pro-preview",
        provider: "gemini",
        endpoint: "generativelanguage.googleapis.com",
        status: "ok",
      },
      visual_review: { status: "skipped", skip_reason: "AI finders are off" },
    },
  });
  const byStage = Object.fromEntries(audit.stages.map((row) => [row.stage, row]));
  assert.equal(byStage.classification.provider, "gemini");
  assert.equal(byStage.classification.endpoint, "generativelanguage.googleapis.com");
  assert.equal(byStage.visual_review.status, "skipped");
  assert.equal(byStage.visual_review.skipReason, "AI finders are off");
  // RUN 5n / Part 3: a null model is kept honestly, and a skipped stage reads
  // "not run" rather than "unknown".
  assert.equal(byStage.visual_review.model, null);
  assert.equal(byStage.visual_review.modelLabel, "not run");
});

test("the analyzer renders Not analysed for a non-ok timeline stage", () => {
  const page = fs.readFileSync(path.join(HERE, "..", "src", "app", "analyzer", "page.jsx"), "utf8");
  assert.match(page, /data-testid="video-events-not-analysed"/);
  assert.match(page, /const eventsStatus = String\(reportData\?\.videoEventsStatus \|\| ""\)\.toLowerCase\(\)/);
  assert.match(page, /const eventsNotAnalysed = eventsStatus === "skipped"/);
  assert.match(page, /"Not analysed"/);
});

test("the run details show the provider and a skipped status", () => {
  const page = fs.readFileSync(path.join(HERE, "..", "src", "app", "analyzer", "page.jsx"), "utf8");
  assert.match(page, /row\.provider/);
  assert.match(page, /row\.status === "skipped"/);
});

test("the report route exposes the real check map and the events status", () => {
  const route = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "api", "analyze", "[jobId]", "report", "route.js"),
    "utf8",
  );
  assert.match(route, /checks: innerQc\.checks/);
  assert.match(route, /videoEventsStatus/);
  assert.match(route, /videoEventsSkipReason/);
});
