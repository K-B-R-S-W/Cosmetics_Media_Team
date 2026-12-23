import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_DURATION_LIMIT_SEC, DEFAULT_DURATION_LIMIT_TEXT, limitSeconds } from "../src/lib/durationLimit.js";

test("a limit typed in minutes is never read as seconds", () => {
  // The same list is checked in backend/tests/test_rules_compat.py.
  for (const [text, seconds] of [
    ["180s max", 180], ["180", 180], ["90 seconds", 90], ["3 min", 180], ["3m", 180], ["1.5 minutes", 90], ["3:00", 180],
  ]) assert.equal(limitSeconds(text), seconds, text);
  assert.equal(limitSeconds(DEFAULT_DURATION_LIMIT_TEXT), DEFAULT_DURATION_LIMIT_SEC);
});

test("an unreadable limit is null, so the default is used", () => {
  for (const text of ["", null, undefined, "none", "0", "0:00"]) assert.equal(limitSeconds(text), null, String(text));
});
