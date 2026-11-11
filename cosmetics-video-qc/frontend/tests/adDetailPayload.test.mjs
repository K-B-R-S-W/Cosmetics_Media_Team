import test from "node:test";
import assert from "node:assert/strict";

import { detailPayload } from "../src/lib/adDetailsResponse.js";

test("P28 a found ad returns the full row", () => {
  const payload = detailPayload({ id: "a1", raw_json: { big: true } });
  assert.equal(payload.status, 200);
  assert.equal(payload.body.ad.id, "a1");
  assert.deepEqual(payload.body.ad.raw_json, { big: true });
});

test("P28 a missing ad is a 404", () => {
  const payload = detailPayload(null);
  assert.equal(payload.status, 404);
  assert.match(payload.body.error, /not found/i);
});
