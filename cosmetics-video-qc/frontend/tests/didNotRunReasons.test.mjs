import test from "node:test";
import assert from "node:assert/strict";

import {
  CHECK_LABELS,
  checkUnavailableReason,
  checksDidNotRunDetail,
  unavailableCheckReasons,
} from "../src/lib/reportMapping.js";

// RUN 5n / Step 3. The worker stores the reason for an unavailable check in
// artifacts.warnings; nothing displayed it. These tests pin the plain-words
// rendering and the corrected label for sustained_soft, which measures VIDEO
// sharpness (Laplacian variance), not audio.

const SUSTAINED_SOFT_WARNING = {
  agent: "qc_checks",
  stage: "qc_checks",
  check_id: "sustained_soft",
  warning_type: "qc_check_unavailable",
  message:
    "sustained_soft could not run: the sharpness measurement has no value "
    + "(resolution too low to rate (576 px wide))",
};

function report(overrides = {}) {
  return {
    checks: { sustained_soft: "unavailable", resolution: "measured" },
    warnings: [SUSTAINED_SOFT_WARNING],
    ...overrides,
  };
}

test("sustained_soft is labelled as a focus/sharpness check, not audio", () => {
  assert.equal(CHECK_LABELS.sustained_soft, "Sustained soft focus");
  assert.doesNotMatch(CHECK_LABELS.sustained_soft, /audio/i);
});

test("the stored reason is read by check_id and stripped of its stage code", () => {
  const reason = checkUnavailableReason(report(), "sustained_soft");
  assert.ok(reason);
  assert.doesNotMatch(reason, /sustained_soft/);
  assert.doesNotMatch(reason, /could not run/);
  assert.match(reason, /sharpness measurement has no value/);
});

test("a check with no stored warning yields no reason rather than an invented one", () => {
  const empty = { checks: { sustained_soft: "unavailable" }, warnings: [] };
  assert.equal(checkUnavailableReason(empty, "sustained_soft"), null);
});

test("a warning for a different check is not borrowed", () => {
  const other = {
    checks: { sustained_soft: "unavailable" },
    warnings: [{ ...SUSTAINED_SOFT_WARNING, check_id: "resolution" }],
  };
  assert.equal(checkUnavailableReason(other, "sustained_soft"), null);
});

test("only qc_check_unavailable warnings are treated as a check reason", () => {
  const wrongType = {
    checks: { sustained_soft: "unavailable" },
    warnings: [{ ...SUSTAINED_SOFT_WARNING, warning_type: "agent_failure" }],
  };
  assert.equal(checkUnavailableReason(wrongType, "sustained_soft"), null);
});

test("reasons are returned only for checks that are actually unavailable", () => {
  const rows = unavailableCheckReasons(report());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "sustained_soft");
  assert.equal(rows[0].label, "Sustained soft focus");
  assert.match(rows[0].reason, /sharpness/);
});

test("the note reads like a sentence, with the reason attached to its label", () => {
  const note = checksDidNotRunDetail(report());
  assert.equal(
    note,
    "1 check did not run (Sustained soft focus: the sharpness measurement has no value "
    + "(resolution too low to rate (576 px wide)))",
  );
});

test("two unavailable checks are joined with a semicolon and plural wording", () => {
  const two = {
    checks: { sustained_soft: "unavailable", watermark: "unavailable" },
    warnings: [SUSTAINED_SOFT_WARNING],
  };
  const note = checksDidNotRunDetail(two);
  assert.match(note, /^2 checks did not run \(/);
  assert.match(note, /; /);
});

test("a report with no unavailable checks has no note at all", () => {
  assert.equal(checksDidNotRunDetail({ checks: { resolution: "measured" } }), null);
  assert.equal(checksDidNotRunDetail({}), null);
});
