"""Review decisions, audit trail and re-review rules (spec section 7.5)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from product_intel import repository as repo

CONFIRM = "confirm"
REJECT = "reject"
DIFFERENT_VARIANT = "different_variant"
UNDO = "undo"
DECISIONS = (CONFIRM, REJECT, DIFFERENT_VARIANT, UNDO)

STATE_BY_DECISION = {
    CONFIRM: "accepted",
    REJECT: "rejected",
    DIFFERENT_VARIANT: "sibling",
}


class ReviewError(ValueError):
    pass


def build_decision(
    match: dict[str, Any],
    decision: str,
    *,
    reviewer_id: str,
    note: str | None = None,
    previous_state: str | None = None,
    evidence_snapshot: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if decision not in DECISIONS:
        raise ReviewError(f"unknown decision: {decision}")
    if not reviewer_id:
        raise ReviewError("reviewer_id is required")
    if decision == CONFIRM and str(match.get("confidence") or "") == "barcode_conflict":
        raise ReviewError("Confirm Match is disabled on a barcode conflict")

    state = str(match.get("state") or "pending")
    previous = previous_state or state
    if decision == UNDO:
        if not previous_state:
            raise ReviewError("undo needs the state to restore")
        new_state = previous_state
        confidence = match.get("confidence")
    else:
        new_state = STATE_BY_DECISION[decision]
        confidence = "confirmed" if decision == CONFIRM else match.get("confidence")

    now = datetime.now(timezone.utc).isoformat()
    match_update = {
        "id": match.get("id"),
        "state": new_state,
        "confidence": confidence,
        "reviewed_by": reviewer_id,
        "reviewed_at": now,
        "review_note": note,
    }
    audit = {
        "match_id": match.get("id"),
        "decision": decision,
        "previous_state": previous,
        "evidence_snapshot": evidence_snapshot or match.get("evidence") or {},
        "reviewer_id": reviewer_id,
        "note": note,
    }
    return {"match_update": match_update, "audit": audit}


def evidence_materially_changed(old_hash: str | None, new_hash: str | None) -> bool:
    return bool(old_hash and new_hash and old_hash != new_hash)


def re_review(
    existing: dict[str, Any],
    new_evidence_hash: str,
) -> bool:
    if str(existing.get("state") or "") not in ("accepted", "rejected", "sibling"):
        return False
    return evidence_materially_changed(existing.get("evidence_hash"), new_evidence_hash)


def persist_decision(
    match: dict[str, Any],
    decision: str,
    *,
    reviewer_id: str,
    note: str | None = None,
    previous_state: str | None = None,
    db: Any = None,
) -> dict[str, Any]:
    result = build_decision(
        match,
        decision,
        reviewer_id=reviewer_id,
        note=note,
        previous_state=previous_state,
    )
    update = result["match_update"]
    repo.set_match_decision(
        str(match.get("id")),
        update["state"],
        reviewer_id=reviewer_id,
        note=note,
        confidence=update.get("confidence"),
        db=db,
    )
    audit = repo.record_review_decision(result["audit"], db=db)
    return {"match": update, "audit": audit}
