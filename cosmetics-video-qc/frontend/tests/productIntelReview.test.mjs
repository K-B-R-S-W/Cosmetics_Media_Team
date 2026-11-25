import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDecision,
  canConfirm,
  evidenceRows,
  reviewReasonOptions,
  sortReviewRows,
} from "../src/lib/productIntel/review.js";

const match = (overrides = {}) => ({
  id: "match-1",
  state: "pending",
  confidence: "name_strong",
  reason: "strong_name",
  evidence: {
    barcode: { ours: null, theirs: null, ours_valid: false, theirs_valid: false },
    manufacturer_code: { ours: null, theirs: null },
    brand: { ours: "cerave", theirs: "cerave" },
    name: { tokens_ours: ["cleanser"], tokens_theirs: ["cleanser"], score: 1 },
    size: { ours: [{ value: 473, unit: "ml", text: "473ml" }], theirs: [{ value: 473, unit: "ml", text: "473ml" }], match: true },
    variant: { ours: null, theirs: null },
    edition: { ours: null, theirs: null, relation: "not_stated" },
  },
  ...overrides,
});

test("confirm sets accepted/confirmed and records the user id only", () => {
  const result = buildDecision({ match: match(), decision: "confirm", reviewerId: "user-1", note: "ok" });
  assert.equal(result.matchUpdate.state, "accepted");
  assert.equal(result.matchUpdate.confidence, "confirmed");
  assert.equal(result.audit.reviewer_id, "user-1");
  assert.equal("reviewer_email" in result.audit, false);
});

test("reject and different variant set the expected states", () => {
  assert.equal(buildDecision({ match: match(), decision: "reject", reviewerId: "u" }).matchUpdate.state, "rejected");
  assert.equal(
    buildDecision({ match: match(), decision: "different_variant", reviewerId: "u" }).matchUpdate.state,
    "sibling",
  );
});

test("undo restores the previous state and confidence", () => {
  const result = buildDecision({
    match: match({ id: "m" }),
    decision: "undo",
    reviewerId: "u",
    previousState: "pending",
    previousConfidence: "name_strong",
  });
  assert.equal(result.matchUpdate.state, "pending");
  assert.equal(result.matchUpdate.confidence, "name_strong");
});

test("confirm is disabled on a barcode conflict", () => {
  const conflict = match({ confidence: "barcode_conflict", reason: "barcode_conflict" });
  assert.equal(canConfirm(conflict), false);
  assert.throws(
    () => buildDecision({ match: conflict, decision: "confirm", reviewerId: "u" }),
    /barcode conflict/i,
  );
});

test("review evidence table exposes the matching fields without prices", () => {
  const rows = evidenceRows(match());
  assert.deepEqual(rows.map((row) => row.label), [
    "Barcode",
    "Manufacturer code",
    "Brand",
    "Normalised name",
    "Size",
    "Variant / colour",
    "Country edition",
  ]);
  assert.equal(rows.some((row) => row.label.toLowerCase().includes("price")), false);
});

test("reason options and sort put barcode first and strong last", () => {
  const rows = [
    { reason: "strong_name", created_at: "2026-11-25T09:00:00Z" },
    { reason: "barcode_conflict", created_at: "2026-11-25T09:02:00Z" },
    { reason: "weak_name", created_at: "2026-11-25T09:01:00Z" },
  ];
  assert.deepEqual(reviewReasonOptions(rows), ["barcode_conflict", "weak_name", "strong_name"]);
  assert.deepEqual(sortReviewRows(rows).map((row) => row.reason), [
    "barcode_conflict",
    "weak_name",
    "strong_name",
  ]);
});
