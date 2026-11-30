import { REVIEW_REASON_LABELS, REVIEW_REASON_ORDER } from "./reviewReasons.js";

/**
 * The reason a row is in the queue.
 *
 * The five `review_*` reasons live in `decision_detail` (migration 045), while
 * the older ones live in `reason`; the queue shows whichever is set so a row is
 * never labelled with a stale generic value.
 */
export function reviewReason(row) {
  const detail = String(row?.decision_detail || "");
  if (detail.startsWith("review_")) return detail;
  return String(row?.reason || detail || "");
}

/** Plain-language text for a reason. Never returns an internal key. */
export function reviewReasonLabel(row) {
  const key = reviewReason(row);
  return REVIEW_REASON_LABELS[key] || "Needs your decision";
}

export function reasonRank(reason) {
  return REVIEW_REASON_ORDER[reason] ?? 99;
}

export function sortReviewRows(rows = []) {
  return [...rows].sort((left, right) => {
    const rank = reasonRank(left.reason) - reasonRank(right.reason);
    if (rank !== 0) return rank;
    const leftTime = new Date(left.created_at || 0).getTime();
    const rightTime = new Date(right.created_at || 0).getTime();
    return leftTime - rightTime;
  });
}

export function canConfirm(match) {
  return String(match?.confidence || "") !== "barcode_conflict";
}

/** A decision made by an automatic rule, never by a person. */
export function isSystemDecision(match) {
  return Boolean(match?.system_rule) || String(match?.reviewed_by || "").startsWith("system:");
}

/** A system decision a person undid. The rules must never decide it again. */
export function isUndone(match) {
  return Boolean(match?.system_undone_at);
}

export function buildDecision({
  match,
  decision,
  reviewerId,
  note = null,
  previousState = null,
  previousConfidence = null,
}) {
  if (!["confirm", "reject", "different_variant", "undo"].includes(decision)) {
    throw new Error("unknown review decision");
  }
  if (!reviewerId) throw new Error("reviewer id is required");
  if (decision === "confirm" && !canConfirm(match)) {
    throw new Error("Confirm Match is disabled on a barcode conflict");
  }

  const state = String(match?.state || "pending");
  const previous = previousState || state;
  let nextState = state;
  let confidence = match?.confidence;

  if (decision === "confirm") {
    nextState = "accepted";
    confidence = "confirmed";
  } else if (decision === "reject") {
    nextState = "rejected";
  } else if (decision === "different_variant") {
    nextState = "sibling";
  } else if (decision === "undo") {
    if (!previousState) throw new Error("undo needs the previous state");
    nextState = previousState;
    confidence = previousConfidence || match?.confidence;
  }

  return {
    matchUpdate: {
      id: match?.id,
      state: nextState,
      confidence,
      reviewed_by: reviewerId,
      reviewed_at: new Date().toISOString(),
      review_note: note,
    },
    audit: {
      match_id: match?.id,
      decision,
      previous_state: previous,
      evidence_snapshot: match?.evidence || {},
      reviewer_id: reviewerId,
      note,
    },
  };
}

export function evidenceRows(match) {
  const evidence = match?.evidence || {};
  const rows = [];
  const barcode = evidence.barcode || {};
  rows.push({
    label: "Barcode",
    ours: barcode.ours || "—",
    theirs: barcode.theirs || "—",
    note:
      barcode.ours || barcode.theirs
        ? `${barcode.ours_valid ? "valid" : "not valid"} / ${barcode.theirs_valid ? "valid" : "not valid"}`
        : "not published",
  });
  const code = evidence.manufacturer_code || {};
  rows.push({ label: "Manufacturer code", ours: code.ours || "—", theirs: code.theirs || "—", note: "" });
  const brand = evidence.brand || {};
  rows.push({ label: "Brand", ours: brand.ours || "—", theirs: brand.theirs || "—", note: "" });
  const name = evidence.name || {};
  rows.push({
    label: "Normalised name",
    ours: (name.tokens_ours || []).join(" ") || "—",
    theirs: (name.tokens_theirs || []).join(" ") || "—",
    note: name.score !== undefined ? `${Math.round(Number(name.score) * 100)}% token match` : "",
  });
  const size = evidence.size || {};
  rows.push({
    label: "Size",
    ours: (size.ours || []).map((item) => item.text || `${item.value} ${item.unit}`).join(", ") || "—",
    theirs: (size.theirs || []).map((item) => item.text || `${item.value} ${item.unit}`).join(", ") || "—",
    note: size.match === true ? "agree" : size.match === false ? "different" : "one side missing",
  });
  const variant = evidence.variant || {};
  rows.push({ label: "Variant / colour", ours: variant.ours || "—", theirs: variant.theirs || "—", note: "" });
  const edition = evidence.edition || {};
  const editionNote =
    {
      same: "same edition",
      not_stated: "neither states one",
      unverified: "one side unstated",
      mismatch: "different editions",
    }[edition.relation] || "—";
  rows.push({
    label: "Country edition",
    ours: edition.ours || "—",
    theirs: edition.theirs || "—",
    note: editionNote,
  });
  return rows;
}

export function reviewReasonOptions(rows = []) {
  return [...new Set(rows.map((row) => reviewReason(row)).filter(Boolean))].sort(
    (left, right) => reasonRank(left) - reasonRank(right),
  );
}
