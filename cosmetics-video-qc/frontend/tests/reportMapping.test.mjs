import test from "node:test";
import assert from "node:assert/strict";

import {
  checksDidNotRunNote,
  classificationIncomplete,
  degradedStageCount,
  intelligenceWarningMessages,
  mapPresenters,
  presenterWarningMessages,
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

test("mapPresenters normalises repeat and first-time presenters and strips invalid thumbnails", () => {
  const mapped = mapPresenters({
    status: "measured",
    sampled_frames: 40,
    faces_detected: 36,
    seconds: 2.4,
    presenters: [
      {
        person_id: "p-1",
        thumbnail: "data:image/jpeg;base64,/9j/4AAQ",
        seconds_on_screen: 20,
        share_of_video: 0.5,
        is_presenter: true,
        matched: true,
        recent_count: 2,
        recent_window: 3,
        in_a_row: 1,
        message: "Same presenter detected. For the next video, change the presenter.",
        detail: "Seen in 2 of your last 3 videos (v3.mp4, 2026-12-05; v1.mp4, 2026-12-03), 1 in a row.",
        first_seen: false,
      },
      {
        person_id: "p-2",
        thumbnail: "javascript:alert(1)",
        seconds_on_screen: 10,
        share_of_video: 0.25,
        is_presenter: true,
        matched: false,
        message: null,
        detail: null,
        first_seen: true,
      },
    ],
  });

  assert.equal(mapped.presenters.length, 2);
  assert.equal(mapped.repeats.length, 1);
  assert.equal(mapped.repeats[0].personId, "p-1");
  assert.equal(mapped.presenters[1].thumbnail, null);
  assert.equal(mapped.presenters[1].firstSeen, true);
});

test("presenter_failure warning does not flip verdict to Incomplete review", () => {
  const report = {
    status: "degraded",
    verdict: "READY",
    mustFixCount: 0,
    checks: { silence: "measured" },
    warnings: [
      {
        agent: "presenter",
        stage: "presenter",
        warning_type: "presenter_failure",
        message: "Presenter tracking could not run: models missing",
      },
    ],
  };

  assert.equal(degradedStageCount(report), 0);
  assert.equal(verdictDisplayForReport(report).label, "Passed");
  assert.deepEqual(presenterWarningMessages(report), [
    "Presenter tracking could not run: models missing",
  ]);
});
