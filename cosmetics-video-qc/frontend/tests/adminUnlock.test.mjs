import test from "node:test";
import assert from "node:assert/strict";
import { unlockOutcome } from "../src/lib/adminUnlock.js";

test("a wrong key (403) is an incorrect password, not a server error", () => {
  assert.equal(unlockOutcome(403).kind, "wrong");
});
test("rate limit, unavailable and real server errors get their own message", () => {
  assert.match(unlockOutcome(429, "30").message, /30 seconds/);
  assert.match(unlockOutcome(429, null).message, /60 seconds/);
  assert.match(unlockOutcome(503).message, /ADMIN_OVERRIDE_KEY/);
  assert.equal(unlockOutcome(500).message, "Server error. Please try again.");
});
