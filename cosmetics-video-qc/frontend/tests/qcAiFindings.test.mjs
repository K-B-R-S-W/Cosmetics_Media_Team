import test from "node:test";
import assert from "node:assert/strict";

import { isValidAiFindersState, normaliseAiFindersState } from "../src/lib/qcAiFindings.js";
import { shouldShowAiFindersOffNote } from "../src/lib/reportMapping.js";

test("the toggle API accepts only the exact on/off values", () => {
  assert.equal(isValidAiFindersState("on"), true);
  assert.equal(isValidAiFindersState("off"), true);
  for (const value of [true, false, "ON", "Off", "1", 1, null, undefined, "", {}, []]) {
    assert.equal(isValidAiFindersState(value), false, `must reject ${JSON.stringify(value)}`);
  }
});

test("a saved settings value normalises to on/off and defaults to off", () => {
  assert.equal(normaliseAiFindersState("on"), "on");
  assert.equal(normaliseAiFindersState("off"), "off");
  assert.equal(normaliseAiFindersState({ state: "on" }), "on");
  assert.equal(normaliseAiFindersState({ state: "off" }), "off");
  assert.equal(normaliseAiFindersState("garbage"), "off");
  assert.equal(normaliseAiFindersState(null), "off");
});

test("the report note appears only for an explicit off state", () => {
  assert.equal(shouldShowAiFindersOffNote({ qcAiFindings: "off" }), true);
  assert.equal(shouldShowAiFindersOffNote({ qcAiFindings: "on" }), false);
  assert.equal(shouldShowAiFindersOffNote({ qcAiFindings: null }), false);
  assert.equal(shouldShowAiFindersOffNote({}), false);
  assert.equal(shouldShowAiFindersOffNote(null), false);
});
