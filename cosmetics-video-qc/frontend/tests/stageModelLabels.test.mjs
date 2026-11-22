import test from "node:test";
import assert from "node:assert/strict";

import { NO_MODEL_STAGES, mapRunAudit, stageModelLabel } from "../src/lib/reportMapping.js";

// RUN 5n / Part 3. The worker records `model: null` when a stage called no model.
// That is TRUE, not an unknown. The old mapping flattened it to "unknown", so a
// deterministic stage looked like a provenance failure next to a real one.
//
// Rule order (ledger first):
//   a. ledger models -> show them, even on a deterministic stage
//   b. deterministic stage -> "no model"
//   c. status skipped -> "not run"
//   d. otherwise -> "unknown" (amber: a model was expected but has no rows)

const DETERMINISTIC = ["preprocessing", "quality", "qc_checks", "qc_judge", "prediction", "reporting"];

test("the deterministic stage list is exactly the six stages with no model", () => {
  assert.deepEqual([...NO_MODEL_STAGES].sort(), [...DETERMINISTIC].sort());
});

test("a ledger model always wins, even for a deterministic stage", () => {
  // AI-finders-on: the audio review records its model under qc_judge, which is
  // also a deterministic stage. The model must show, not "no model".
  assert.equal(stageModelLabel("qc_judge", "gemini-3.1-pro-preview", "ok"), "gemini-3.1-pro-preview");
  assert.equal(stageModelLabel("quality", "gemini-4-argon", "ok"), "gemini-4-argon");
});

test("a deterministic stage with no ledger model reads no model", () => {
  for (const stage of DETERMINISTIC) {
    assert.equal(stageModelLabel(stage, null, "ok"), "no model", stage);
  }
});

test("a skipped stage reads not run", () => {
  for (const stage of ["visual_review", "audio_review", "brand_review"]) {
    assert.equal(stageModelLabel(stage, null, "skipped"), "not run", stage);
  }
});

test("a model-backed stage with no ledger rows is the honest unknown", () => {
  for (const stage of ["classification", "vision_events", "speech_music", "intelligence", "ocr"]) {
    assert.equal(stageModelLabel(stage, null, "ok"), "unknown", stage);
  }
});

// The real job 91a3b5be (18:48 Sri Lanka time) audit trail, verbatim.
const JOB_18_48_AUDIT = {
  started_at: "2026-11-22T13:14:48+00:00",
  finished_at: "2026-11-22T13:18:53+00:00",
  stages: {
    ocr: { model: "gemini-3.1-pro-preview", status: "ok", seconds: 216.099 },
    quality: { model: null, status: "ok", seconds: 47.176 },
    qc_judge: { model: null, status: "ok", seconds: 0.05 },
    qc_checks: { model: null, status: "ok", seconds: 5.732 },
    reporting: { model: null, status: "ok", seconds: 0.0 },
    audio_review: { model: null, status: "skipped", skip_reason: "AI finders are off" },
    brand_review: { model: null, status: "skipped", skip_reason: "AI finders are off" },
    intelligence: { model: "gemini-3.1-pro-preview + gemini-embedding-001", status: "ok", seconds: 1.37 },
    speech_music: { model: "gemini-3.1-pro-preview", status: "ok", seconds: 3.1 },
    preprocessing: { model: null, status: "ok", seconds: 17.741 },
    vision_events: { model: "gemini-4-argon", status: "ok", seconds: 60.466 },
    visual_review: { model: null, status: "skipped", skip_reason: "AI finders are off" },
    classification: { model: "gemini-3.1-pro-preview", status: "ok", seconds: 12.146 },
  },
};

test("the 18:48 job's stages replay to the exact labels", () => {
  const mapped = mapRunAudit(JOB_18_48_AUDIT);
  const label = Object.fromEntries(mapped.stages.map((row) => [row.stage, row.modelLabel]));

  assert.deepEqual(label, {
    ocr: "gemini-3.1-pro-preview",
    quality: "no model",
    qc_judge: "no model",
    qc_checks: "no model",
    reporting: "no model",
    audio_review: "not run",
    brand_review: "not run",
    intelligence: "gemini-3.1-pro-preview + gemini-embedding-001",
    speech_music: "gemini-3.1-pro-preview",
    preprocessing: "no model",
    vision_events: "gemini-4-argon",
    visual_review: "not run",
    classification: "gemini-3.1-pro-preview",
  });
});

test("only the genuinely missing model is flagged amber, never a no-model stage", () => {
  const mapped = mapRunAudit(JOB_18_48_AUDIT);
  const flagged = mapped.stages.filter((row) => row.modelUncertain).map((row) => row.stage);
  assert.deepEqual(flagged, []);
  // A model-backed stage with no rows IS flagged.
  assert.equal(mapRunAudit({ stages: { classification: { model: null, status: "ok" } } })
    .stages[0].modelUncertain, true);
});

test("the backend's null is preserved instead of being flattened", () => {
  const mapped = mapRunAudit({ stages: { quality: { model: null, status: "ok" } } });
  assert.equal(mapped.stages[0].model, null);
  assert.equal(mapped.stages[0].modelLabel, "no model");
});

test("an AI-finders-on run attributes the audio model to qc_judge, not no model", () => {
  const mapped = mapRunAudit({
    stages: {
      qc_judge: { model: "gemini-3.1-pro-preview", status: "ok" },
      audio_review: { model: "gemini-3.1-pro-preview", status: "ok" },
      visual_review: { model: "gemini-3.1-pro-preview", status: "ok" },
    },
  });
  const byStage = Object.fromEntries(mapped.stages.map((row) => [row.stage, row]));
  assert.equal(byStage.qc_judge.modelLabel, "gemini-3.1-pro-preview");
  assert.equal(byStage.audio_review.modelLabel, "gemini-3.1-pro-preview");
  assert.equal(byStage.visual_review.modelLabel, "gemini-3.1-pro-preview");
  for (const row of mapped.stages) {
    assert.notEqual(row.modelLabel, "no model", row.stage);
    assert.equal(row.modelUncertain, false, row.stage);
  }
});

test("a prediction stage that never ran (locked) reads no model, not unknown", () => {
  const mapped = mapRunAudit({ stages: { prediction: { model: null, status: "locked" } } });
  assert.equal(mapped.stages[0].modelLabel, "no model");
  assert.equal(mapped.stages[0].modelUncertain, false);
});
