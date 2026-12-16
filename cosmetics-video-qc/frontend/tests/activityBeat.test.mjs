import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { BEAT_EVERY_MS, IDLE_LIMIT_MS, shouldBeat } from "../src/lib/activityBeat.js";

const now = Date.parse("2026-12-17T06:00:00Z");

test("reports while there was input in the last 2 hours, including over lunch", () => {
  assert.equal(shouldBeat({ now, lastInput: now, lastBeat: NaN }), true);
  assert.equal(shouldBeat({ now, lastInput: now - 60 * 60_000, lastBeat: now - 60_000 }), true);
});

test("pauses after 2 hours without mouse or keyboard", () => {
  assert.equal(shouldBeat({ now, lastInput: now - IDLE_LIMIT_MS, lastBeat: NaN }), false);
  assert.equal(shouldBeat({ now, lastInput: NaN, lastBeat: NaN }), false);
});

test("a second tab stays quiet while another one reported this minute", () => {
  assert.equal(shouldBeat({ now, lastInput: now, lastBeat: now - 1000 }), false);
  assert.equal(shouldBeat({ now, lastInput: now, lastBeat: now - BEAT_EVERY_MS }), true);
});

test("a clock that jumped backwards does not silence reporting", () => {
  assert.equal(shouldBeat({ now, lastInput: now, lastBeat: now + 3_600_000 }), true);
});

test("the heartbeat route takes the user from the session and never reads the body", () => {
  const source = fs.readFileSync(new URL("../src/app/api/activity/heartbeat/route.js", import.meta.url), "utf8");
  assert.match(source, /getCurrentUser\(\)/);
  assert.match(source, /p_user: user\.id/);
  assert.doesNotMatch(source, /request\.(json|text|formData)\(/);
});
