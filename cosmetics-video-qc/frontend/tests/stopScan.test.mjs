import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCancelDetails,
  isActiveScanStatus,
  parseScanDetails,
  validateStopRequest,
} from "../src/lib/stopScan.js";

test("only queued and running scans can be stopped", () => {
  assert.equal(isActiveScanStatus("queued"), true);
  assert.equal(isActiveScanStatus("RUNNING"), true);
  assert.equal(isActiveScanStatus("success"), false);
  assert.equal(isActiveScanStatus("partial"), false);
  assert.equal(isActiveScanStatus("error"), false);
  assert.equal(isActiveScanStatus(null), false);
});

test("a stop request needs a run id", () => {
  assert.deepEqual(validateStopRequest({ runId: " run-1 " }), { runId: "run-1" });
  assert.equal(validateStopRequest({}).error, "runId is required");
  assert.equal(validateStopRequest({ runId: "   " }).error, "runId is required");
});

test("the cancel details preserve existing fields and record who/when", () => {
  const details = buildCancelDetails(
    { days: 7, cancel_requested_by: "old" },
    { email: "tester@example.com" },
    Date.parse("2026-11-12T07:00:00Z"),
  );
  assert.equal(details.days, 7);
  assert.equal(details.cancel_requested, true);
  assert.equal(details.cancel_requested_by, "tester@example.com");
  assert.equal(details.cancel_requested_at, "2026-11-12T07:00:00.000Z");
});

test("scan details parse from objects and JSON strings", () => {
  assert.deepEqual(parseScanDetails('{"days":7}'), { days: 7 });
  assert.deepEqual(parseScanDetails({ days: 7 }), { days: 7 });
  assert.deepEqual(parseScanDetails("not json"), {});
  assert.deepEqual(parseScanDetails(null), {});
});
