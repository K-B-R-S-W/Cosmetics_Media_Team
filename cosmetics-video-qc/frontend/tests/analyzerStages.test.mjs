import test from "node:test";
import assert from "node:assert/strict";

import {
  CREEP_STEP,
  PROGRESS_MILESTONES,
  STAGE_REPORTED_PCT,
  creepProgress,
  mapStageNameToIndex,
  nextProgressTarget,
  resolvePipelineDisplay,
  stageCircleState,
} from "../src/lib/analyzerStages.js";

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

test("the documented milestones match the worker's reported values", () => {
  assert.deepEqual(PROGRESS_MILESTONES, [0, 15, 30, 45, 65, 70, 75, 85, 90, 95, 100]);
  assert.deepEqual(STAGE_REPORTED_PCT, [0, 15, 30, 45, 70, 85, 90, 95]);
});

test("the next target is the first milestone above the reported percent", () => {
  assert.equal(nextProgressTarget(0), 15);
  assert.equal(nextProgressTarget(15), 30);
  assert.equal(nextProgressTarget(30), 45);
  assert.equal(nextProgressTarget(45), 65);
  assert.equal(nextProgressTarget(65), 70);
  assert.equal(nextProgressTarget(70), 75);
  assert.equal(nextProgressTarget(75), 85);
  assert.equal(nextProgressTarget(95), 100);
  assert.equal(nextProgressTarget(100), 100);
});

test("creep moves forward slowly and never reaches the next stage value", () => {
  let value = 0;
  for (let i = 0; i < 200; i += 1) {
    value = creepProgress(value, 15);
    assert.ok(value >= 0, "never negative");
    assert.ok(value < 15, `creep reached the target: ${value}`);
  }
  assert.equal(value, 14.5);
  assert.equal(creepProgress(value, 15), 14.5);
  assert.equal(creepProgress(14.5, 30), 15.3);
  assert.equal(creepProgress(95, 100), 95.8);
  assert.equal(CREEP_STEP, 0.8);
});

test("creep never moves backwards when a stale response arrives", () => {
  const value = creepProgress(40, 30);
  assert.equal(value, 40);
  const display = resolvePipelineDisplay({ reportedPct: 30, previousPct: 40, stageIndex: 2, status: "running" });
  assert.equal(display.displayPct, 40);
  assert.equal(display.targetPct, 45);
});

test("a queued job checks Upload and starts at Preprocessing", () => {
  const display = resolvePipelineDisplay({ reportedPct: 0, previousPct: 0, stageIndex: 0, status: "queued" });
  assert.equal(display.currentIndex, 1);
  assert.equal(display.displayPct, 0);
  assert.equal(display.targetPct, 15);
  assert.equal(stageCircleState(0, { currentIndex: display.currentIndex, analyzing: true }), "done");
  assert.equal(stageCircleState(1, { currentIndex: display.currentIndex, analyzing: true }), "active");
});

test("completion fills the bar and every circle", () => {
  const display = resolvePipelineDisplay({ reportedPct: 95, previousPct: 96, stageIndex: 7, status: "completed" });
  assert.equal(display.displayPct, 100);
  assert.equal(display.completed, true);
  for (let index = 0; index < 8; index += 1) {
    assert.equal(stageCircleState(index, { currentIndex: 7, analyzing: true, completed: true }), "done");
  }
});

test("the circle states are done, active, or pending", () => {
  const options = { currentIndex: 3, analyzing: true };
  assert.equal(stageCircleState(0, options), "done");
  assert.equal(stageCircleState(3, options), "active");
  assert.equal(stageCircleState(4, options), "pending");
  assert.equal(stageCircleState(3, { currentIndex: 3, analyzing: false }), "idle");
});

import { stageAlignedBarPct } from "../src/lib/analyzerStages.js";

test("stageAlignedBarPct keeps the bar inside the active stage's slice", () => {
  // 8 slices of 12.5. Upload bytes at 84% stay in slice 1 (<12.5), never 84% of the bar.
  const upload = stageAlignedBarPct({ stageIndex: 0, uploadPct: 84, uploading: true });
  assert.ok(upload > 0 && upload < 12.5);
  // Transcription (stage 2) at worker 44% fills only slice 3 (25-37.5).
  const trans = stageAlignedBarPct({ stageIndex: 2, workerPct: 44 });
  assert.ok(trans >= 25 && trans < 37.5, String(trans));
  // Never reaches the next slice boundary until the stage changes.
  for (let stage = 0; stage < 8; stage += 1) {
    const full = stageAlignedBarPct({ stageIndex: stage, workerPct: 100, uploadPct: 100 });
    assert.ok(full < ((stage + 1) / 8) * 100, `stage ${stage} reached the next slice`);
  }
});

test("stageAlignedBarPct is monotonic across stages and 100 only when completed", () => {
  let previous = -1;
  for (const [stageIndex, workerPct] of [[1, 0], [1, 14], [2, 30], [2, 44], [3, 45], [3, 65], [4, 70], [5, 85], [6, 90], [7, 95]]) {
    const value = stageAlignedBarPct({ stageIndex, workerPct });
    assert.ok(value >= previous, `went backwards at stage ${stageIndex}/${workerPct}`);
    previous = value;
  }
  assert.ok(previous < 100);
  assert.equal(stageAlignedBarPct({ stageIndex: 7, workerPct: 100, completed: true }), 100);
});
