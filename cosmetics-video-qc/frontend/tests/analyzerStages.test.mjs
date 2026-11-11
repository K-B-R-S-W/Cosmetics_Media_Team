import test from "node:test";
import assert from "node:assert/strict";

import { mapStageNameToIndex } from "../src/lib/analyzerStages.js";

// The backend emits these stage names from worker/orchestrator.py, in pipeline order.
const BACKEND_STAGES = [
  "preprocessing",
  "speech_music",
  "classification",
  "vision_events",
  "qc_checks",
  "qc_judge",
  "intelligence",
  "prediction",
  "reporting",
];

test("every backend stage maps to a non-zero index", () => {
  for (const stage of BACKEND_STAGES) {
    assert.notEqual(mapStageNameToIndex(stage), 0, `${stage} must not fall through to index 0`);
  }
});

test("backend stage indices never decrease through the pipeline", () => {
  const indices = BACKEND_STAGES.map(mapStageNameToIndex);
  for (let i = 1; i < indices.length; i += 1) {
    assert.ok(
      indices[i] >= indices[i - 1],
      `${BACKEND_STAGES[i]} (${indices[i]}) moved backwards from ${BACKEND_STAGES[i - 1]} (${indices[i - 1]})`,
    );
  }
});

test("qc_checks sits beside qc_judge without changing the other mappings", () => {
  assert.equal(mapStageNameToIndex("qc_checks"), 4);
  assert.equal(mapStageNameToIndex("qc_judge"), 4);
  assert.equal(mapStageNameToIndex("preprocessing"), 1);
  assert.equal(mapStageNameToIndex("speech_music"), 2);
  assert.equal(mapStageNameToIndex("vision_events"), 3);
  assert.equal(mapStageNameToIndex("intelligence"), 5);
  assert.equal(mapStageNameToIndex("prediction"), 6);
  assert.equal(mapStageNameToIndex("reporting"), 7);
});

test("unknown and queue states keep their existing mapping", () => {
  assert.equal(mapStageNameToIndex("queued"), 0);
  assert.equal(mapStageNameToIndex("claimed"), 0);
  assert.equal(mapStageNameToIndex("not_a_stage"), 0);
});
