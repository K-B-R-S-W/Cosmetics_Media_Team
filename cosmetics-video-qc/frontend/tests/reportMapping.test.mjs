import test from "node:test";
import assert from "node:assert/strict";

import {
  checksDidNotRunNote,
  classificationIncomplete,
  degradedStageCount,
  intelligenceWarningMessages,
  verdictDisplayForReport,
} from "../src/lib/reportMapping.js";

test("degraded known stages are counted once, even from warnings", () => {
  const report = {
    status: "degraded",
    runAudit: {
      stages: [
        { stage: "ocr", status: "failed" },
        { stage: "classification", status: "degraded" },
        { stage: "qc_checks", status: "completed" },
      ],
    },
    warnings: [{ agent: "ocr" }, { agent: "speech_music" }],
  };
  assert.equal(degradedStageCount(report), 3);
});

test("a degraded status without stage detail still says one check", () => {
  assert.equal(degradedStageCount({ status: "degraded" }), 1);
  assert.equal(degradedStageCount({ status: "completed" }), 0);
});

test("a degraded report with no must-fix shows Incomplete review in amber", () => {
  // RUN 5n / Step 2: the approved precedence is
  // Needs fixes > Incomplete review > Checks suggested > Passed.
  const view = verdictDisplayForReport({
    status: "degraded",
    verdict: "READY",
    runAudit: { stages: [{ stage: "ocr", status: "failed" }] },
  });
  assert.equal(view.label, "Incomplete review");
  assert.equal(view.tone, "warn");
});

test("a must-fix outranks an incomplete review", () => {
  const view = verdictDisplayForReport({
    status: "degraded",
    verdict: "NEEDS_FIXES",
    mustFixCount: 1,
    runAudit: { stages: [{ stage: "ocr", status: "failed" }] },
  });
  assert.equal(view.label, "Needs fixes");
  assert.equal(view.tone, "fail");
  // The gap is not lost: it is reported as a separate note, not as the verdict.
  assert.equal(view.incomplete, true);
});

test("a clean report keeps the stored verdict mapping", () => {
  const view = verdictDisplayForReport({ status: "completed", verdict: "READY", runAudit: { stages: [] } });
  // RUN 5n / Part 3: stored READY now reads "Passed" in the app and the PDF.
  assert.equal(view.label, "Passed");
  assert.equal(view.tone, "pass");
});

test("classification is incomplete on a failed stage, a warning or zero confidence", () => {
  assert.equal(
    classificationIncomplete({ runAudit: { stages: [{ stage: "classification", status: "failed" }] } }),
    true,
  );
  assert.equal(classificationIncomplete({ warnings: [{ agent: "classification" }] }), true);
  assert.equal(classificationIncomplete({ classification: { confidence: 0 } }), true);
  assert.equal(classificationIncomplete({ classification: { confidence: null } }), false);
  assert.equal(classificationIncomplete({ classification: { confidence: 92 } }), false);
  assert.equal(
    classificationIncomplete({
      status: "degraded",
      classification: { confidence: 92 },
      runAudit: { stages: [{ stage: "classification", status: "completed" }] },
    }),
    false,
  );
});

test("intelligence_failure only with status degraded does not trigger Incomplete review or banner", () => {
  const report = {
    status: "degraded",
    verdict: "READY",
    mustFixCount: 0,
    checks: {
      silence: "measured",
      resolution: "measured",
      sustained_soft: "measured",
      spelling_catalog: "measured",
    },
    runAudit: {
      stages: [
        { stage: "ocr", status: "completed" },
        { stage: "qc_checks", status: "completed" },
        { stage: "intelligence", status: "degraded" },
      ],
    },
    warnings: [
      {
        agent: "intelligence",
        stage: "intelligence",
        warning_type: "intelligence_failure",
        message: "Competitive context could not be built: RuntimeError: timeout",
      },
    ],
  };

  assert.equal(degradedStageCount(report), 0);
  assert.equal(checksDidNotRunNote(report), null);
  const view = verdictDisplayForReport(report);
  assert.equal(view.label, "Passed");
  assert.equal(view.incomplete, false);
  assert.deepEqual(intelligenceWarningMessages(report), [
    "Competitive context could not be built: RuntimeError: timeout",
  ]);
});

test("a real unavailable check still yields Incomplete review and names the check", () => {
  const report = {
    status: "completed",
    verdict: "READY",
    mustFixCount: 0,
    checks: {
      silence: "measured",
      sustained_soft: "unavailable",
    },
    warnings: [],
  };

  assert.equal(degradedStageCount(report), 1);
  assert.equal(checksDidNotRunNote(report), "1 check did not run (Sustained soft focus)");
  assert.equal(verdictDisplayForReport(report).label, "Incomplete review");
});

test("ocr degraded still yields Incomplete review even when checks are measured", () => {
  const report = {
    status: "degraded",
    verdict: "READY",
    mustFixCount: 0,
    checks: { silence: "measured" },
    runAudit: { stages: [{ stage: "ocr", status: "degraded" }] },
    warnings: [],
  };

  assert.equal(degradedStageCount(report), 1);
  assert.equal(verdictDisplayForReport(report).label, "Incomplete review");
});
