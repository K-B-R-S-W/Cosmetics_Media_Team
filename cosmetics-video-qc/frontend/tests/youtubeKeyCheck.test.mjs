import test from "node:test";
import assert from "node:assert/strict";
import { classifyYoutubeKeyResponse } from "../src/lib/youtubeKeyCheck.js";

test("classifies every key-check outcome without echoing a key", () => {
  assert.equal(classifyYoutubeKeyResponse({ missing: true }).status, "missing");
  assert.equal(classifyYoutubeKeyResponse({ network: true }).status, "network");
  assert.deepEqual(classifyYoutubeKeyResponse({ status: 200 }).ok, true);
  assert.equal(
    classifyYoutubeKeyResponse({ status: 403, payload: { error: { errors: [{ reason: "quotaExceeded" }] } } }).status,
    "quota",
  );
  assert.equal(classifyYoutubeKeyResponse({ status: 400, payload: {} }).status, "invalid");
  assert.equal(classifyYoutubeKeyResponse({ status: 500 }).status, "error");
});
