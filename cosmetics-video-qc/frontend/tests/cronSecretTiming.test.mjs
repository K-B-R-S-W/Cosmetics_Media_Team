/**
 * RUN 11 / F-10: the cron secret comparison must not leak its length by timing.
 *
 * isCronAuthorized() used `header === \`Bearer ${secret}\``, which short-circuits on
 * the first differing byte. It now uses the same sha256 + timingSafeEqual helper the
 * admin override uses, which is constant-time for equal-length digests and safe for
 * different-length inputs.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { isCronAuthorized } from "../src/lib/competitorSchedule.js";
import { constantTimeEqual } from "../src/lib/adminAuth.js";

const SECRET = "s3cret-cron-value-32-chars-long";

test("the right bearer token is accepted", () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, SECRET), true);
});

test("a wrong token of the same length is rejected", () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET.slice(0, -1)}x`, SECRET), false);
});

test("a prefix of the secret is rejected", () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET.slice(0, 8)}`, SECRET), false);
});

test("a different length is rejected without throwing", () => {
  assert.equal(isCronAuthorized("Bearer short", SECRET), false);
  assert.equal(isCronAuthorized(`Bearer ${SECRET}extra`, SECRET), false);
});

test("a missing or malformed header is rejected", () => {
  assert.equal(isCronAuthorized(null, SECRET), false);
  assert.equal(isCronAuthorized("", SECRET), false);
  assert.equal(isCronAuthorized(SECRET, SECRET), false, "the Bearer prefix is required");
  assert.equal(isCronAuthorized(`bearer ${SECRET}`, SECRET), false, "case matters");
});

test("an unset secret always fails closed", () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, ""), false);
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, undefined), false);
  assert.equal(isCronAuthorized(`Bearer `, ""), false);
});

test("constantTimeEqual itself is length-safe", () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
  assert.equal(constantTimeEqual("", ""), true);
  assert.equal(constantTimeEqual(null, "abc"), false);
  assert.equal(constantTimeEqual("abc", 42), false);
});

test("the implementation no longer uses a plain string comparison", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/lib/competitorSchedule.js", import.meta.url),
    "utf8",
  );
  const start = source.indexOf("export function isCronAuthorized");
  const body = source.slice(start, source.indexOf("\n}", start) + 2);
  assert.doesNotMatch(body, /header\s*===/, "must not compare with ===");
  assert.match(body, /constantTimeEqual/, "must use the shared constant-time helper");
});
