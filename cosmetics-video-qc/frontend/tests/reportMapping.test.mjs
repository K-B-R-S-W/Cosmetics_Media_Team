import test from "node:test";
import assert from "node:assert/strict";

import {
  classificationIncomplete,
  degradedStageCount,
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

test("a degraded report shows Incomplete review and keeps the tone amber", () => {
  const view = verdictDisplayForReport({
    status: "degraded",
    verdict: "READY",
    runAudit: { stages: [{ stage: "ocr", status: "failed" }] },
  });
  assert.equal(view.label, "Incomplete review");
  assert.equal(view.tone, "warn");
});

test("a clean report keeps the stored verdict mapping", () => {
  const view = verdictDisplayForReport({ status: "completed", verdict: "READY", runAudit: { stages: [] } });
  assert.equal(view.label, "Ready");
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
