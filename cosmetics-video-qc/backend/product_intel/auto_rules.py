"""Automatic review rules (CHECKPOINT 11 section A, final model).

Applied to every candidate as it is persisted, and once to the existing rows by
``scripts/product_intel_apply_rules.py``.

  1. both sides have a valid GTIN
       equal   -> accepted, barcode_verified
       differ  -> rejected, barcode_conflict
  2. one or neither side has a valid GTIN
       a hard conflict (size, form, shade/variant, bundle, number) -> rejected
       name score < RULE_SCORE                                      -> rejected
       size missing on one side                                     -> pending
       offer maps to more than one own variant at >= RULE_SCORE      -> pending
       otherwise                                                     -> confirmed

Country edition is ignored: a store naming an import edition is not a
different product. Price is never read.

Hard invariants:
  * A row with a human reviewer is never touched.
  * A row whose system decision a person undid is never decided again.
  * Deciding writes the audit row before the match and deletes nothing.
  * Several competitor offers for the SAME own variant are allowed; only an
    offer that matches more than one own variant is ambiguous.
"""

from __future__ import annotations

from typing import Any, Iterable

from product_intel.matching import (
    CONFIDENCE_BARCODE_VERIFIED,
    RULE_SCORE,
    bundle_conflict_for,
    form_conflict_for,
    numbers_conflict,
    size_agreement,
    variant_conflict_for,
)

RULE_BARCODE_DIFFERS = "barcode_differs"
RULE_BARCODE_MATCH = "barcode_match"
RULE_CONFIRM_NAME = "name_confirmed"
RULE_BELOW_THRESHOLD = "below_threshold"
RULE_HARD_CONFLICT = "hard_conflict"
SYSTEM_PREFIX = "system:rule:"

# product_intel_review_decisions.reviewer_id is NOT NULL (migration 036) and it
# is a UUID, so a rule cannot write "system:rule:<name>" there. Dropping the
# NOT NULL would not be additive, so a system decision stores this all-zero
# sentinel and is identified by reviewer_kind = 'system' plus system_rule.
SYSTEM_REVIEWER_ID = "00000000-0000-0000-0000-000000000000"

# States the rules can act on. An accepted row is already verified and is never
# re-decided; anything a person touched is out of scope.
DECIDABLE_STATES = ("pending", "rejected")


class RuleOutcome:
    """What the rules decided for one match row.

    ``reason`` is the legacy class the 036 CHECK accepts, and ``detail`` is the
    precise cause stored in ``decision_detail`` (migration 045). Keeping both
    means old readers keep working and a served screen never breaks.
    """

    __slots__ = ("action", "rule", "reason", "detail", "note", "state", "confidence")

    def __init__(self, action, *, rule=None, reason=None, detail=None, note=None, state=None, confidence=None):
        self.action = action
        self.rule = rule
        self.reason = reason
        self.detail = detail
        self.note = note
        self.state = state
        self.confidence = confidence

    def as_dict(self) -> dict[str, Any]:
        return {
            "action": self.action,
            "rule": self.rule,
            "reason": self.reason,
            "detail": self.detail,
            "note": self.note,
            "state": self.state,
            "confidence": self.confidence,
        }


NO_CHANGE = RuleOutcome("none")


def is_human_decided(match: dict[str, Any]) -> bool:
    """A row a person touched is out of scope forever."""
    if match.get("reviewed_by"):
        return True
    return str(match.get("decision_source") or "") == "human"


def was_undone(match: dict[str, Any]) -> bool:
    """A person undid the system decision for this pair."""
    return bool(match.get("system_undone_at"))


def _score(match: dict[str, Any]) -> float | None:
    evidence = match.get("evidence") or {}
    value = (evidence.get("name") or {}).get("score")
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _barcode(match: dict[str, Any]) -> dict[str, Any]:
    return (match.get("evidence") or {}).get("barcode") or {}


def decide_barcode(match: dict[str, Any]) -> RuleOutcome | None:
    """Rule 1 and rule 2: the barcode decides whenever both sides have one."""
    barcode = _barcode(match)
    ours_valid = bool(barcode.get("ours_valid"))
    theirs_valid = bool(barcode.get("theirs_valid"))
    ours_value = str(barcode.get("ours") or "")
    theirs_value = str(barcode.get("theirs") or "")
    if not (ours_valid and theirs_valid and ours_value and theirs_value):
        return None
    if ours_value == theirs_value:
        if str(match.get("state") or "") == "accepted" and str(
            match.get("confidence") or ""
        ) == CONFIDENCE_BARCODE_VERIFIED:
            return NO_CHANGE
        return RuleOutcome(
            "accept",
            rule=RULE_BARCODE_MATCH,
            reason="barcode",
            detail="barcode_match",
            note=f"{SYSTEM_PREFIX}{RULE_BARCODE_MATCH}: barcodes equal ({ours_value})",
            state="accepted",
            confidence="barcode_verified",
        )
    return RuleOutcome(
        "reject",
        rule=RULE_BARCODE_DIFFERS,
        reason="barcode_conflict",
        detail="barcode_conflict",
        note=(
            f"{SYSTEM_PREFIX}{RULE_BARCODE_DIFFERS}: valid barcodes differ "
            f"({ours_value} vs {theirs_value})"
        ),
        state="rejected",
    )


def hard_conflict(match: dict[str, Any], *, own_variant: dict[str, Any], offer: dict[str, Any]) -> str | None:
    """The conflict that makes two records different products, if any.

    Size is checked from the product rows themselves rather than from a stored
    boolean, so a title size that changed upstream is judged on its current
    value. ``size_agreement`` returns False only when both sides state a size
    and none agrees; None (a missing size) is not a conflict.
    """
    if variant_conflict_for(own_variant, offer):
        return "variant_conflict"
    if form_conflict_for(own_variant, offer):
        return "form_conflict"
    if numbers_conflict(str((match.get("evidence") or {}).get("numbers") or "")):
        return "number_conflict"
    if size_agreement(own_variant, offer) is False:
        return "size_conflict"
    if bundle_conflict_for(own_variant, offer):
        return "bundle_conflict"
    evidence = match.get("evidence") or {}
    if evidence.get("bundle_conflict"):
        return "bundle_conflict"
    return None


def _legacy_reason(detail: str) -> str:
    """The 036 reason class that covers a precise detail.

    The CHECK from 036 is untouched, so every write keeps a value it accepts.
    """
    if detail in (
        "size_conflict",
        "form_conflict",
        "number_conflict",
        "variant_conflict",
        "bundle_conflict",
        "size_unknown",
        "ambiguous_name",
    ):
        return "strong_name"
    if detail == "below_threshold":
        return "weak_name"
    if detail == "barcode_conflict":
        return "barcode_conflict"
    if detail == "barcode_match":
        return "barcode"
    return "strong_name"


def _already(outcome: RuleOutcome, match: dict[str, Any]) -> bool:
    """Would writing this outcome change nothing?

    Keeps a repeated rule pass idempotent, so re-running the rules over rows the
    rules already decided never writes a second audit row for the same result.
    """
    if outcome.action == "none":
        return True
    if str(match.get("state") or "") != str(outcome.state or ""):
        return False
    if str(match.get("decision_detail") or "") != str(outcome.detail or ""):
        return False
    if outcome.action == "reject":
        return (
            str(match.get("reason") or "") == str(outcome.reason or "")
            and str(match.get("system_rule") or "") == str(outcome.rule or "")
        )
    if outcome.confidence and str(match.get("confidence") or "") != outcome.confidence:
        return False
    return str(match.get("system_rule") or "") == str(outcome.rule or "")


def apply_rules(
    match: dict[str, Any],
    *,
    own_variant: dict[str, Any],
    offer: dict[str, Any],
    store_candidates: dict[str, Any] | None = None,
) -> RuleOutcome:
    """Decide one row. Never reads price; never overrides a person.

    ``store_candidates`` carries the ambiguity counts for the store this offer
    belongs to::

        {"offer_candidates": {offer_id: count of own variants at >= RULE_SCORE}}

    Only the offer side is counted. Several competitor offers for the same own
    variant are duplicate listings of one product, which is normal.
    """
    if is_human_decided(match) or was_undone(match):
        return NO_CHANGE
    if str(match.get("state") or "") not in DECIDABLE_STATES:
        return NO_CHANGE

    barcode_outcome = decide_barcode(match)
    if barcode_outcome is not None:
        return NO_CHANGE if _already(barcode_outcome, match) else barcode_outcome

    conflict = hard_conflict(match, own_variant=own_variant, offer=offer)
    if conflict:
        outcome = RuleOutcome(
            "reject",
            rule=RULE_HARD_CONFLICT,
            reason=_legacy_reason(conflict),
            detail=conflict,
            note=f"{SYSTEM_PREFIX}{RULE_HARD_CONFLICT}: {conflict}",
            state="rejected",
        )
        return NO_CHANGE if _already(outcome, match) else outcome

    score = _score(match)
    if score is None:
        return NO_CHANGE
    if score < RULE_SCORE:
        previous = str(match.get("system_rule") or "")
        if str(match.get("state")) == "rejected" and previous == RULE_BELOW_THRESHOLD:
            return NO_CHANGE
        return RuleOutcome(
            "reject",
            rule=RULE_BELOW_THRESHOLD,
            reason=_legacy_reason("below_threshold"),
            detail="below_threshold",
            note=f"{SYSTEM_PREFIX}{RULE_BELOW_THRESHOLD}: score {score:.4f} < {RULE_SCORE}",
            state="rejected",
        )

    if size_agreement(own_variant, offer) is None:
        return RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason=_legacy_reason("size_unknown"),
            detail="size_unknown",
            note=f"score {score:.4f}; one side states no size",
        )

    counts = store_candidates or {}
    offer_counts = counts.get("offer_candidates") or {}
    offer_id = str(match.get("offer_id") or "")
    if offer_counts.get(offer_id, 0) > 1:
        return RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason=_legacy_reason("ambiguous_name"),
            detail="ambiguous_name",
            note=(
                f"score {score:.4f} but this offer maps to "
                f"{offer_counts.get(offer_id, 0)} own variants at >= {RULE_SCORE}"
            ),
        )

    outcome = RuleOutcome(
        "accept",
        rule=RULE_CONFIRM_NAME,
        reason="strong_name",
        detail="confirmed_by_rule",
        note=f"{SYSTEM_PREFIX}{RULE_CONFIRM_NAME}: score {score:.4f}, one own candidate, no conflict",
        state="accepted",
        confidence="confirmed",
    )
    return NO_CHANGE if _already(outcome, match) else outcome


def candidate_counts(
    matches: Iterable[dict[str, Any]],
) -> dict[str, dict[str, int]]:
    """Count >= RULE_SCORE candidates per competitor offer, inside one store.

    Only the offer side matters: one competitor listing that maps to several own
    variants is ambiguous, while several competitor listings for one own variant
    are duplicate listings and are fine.
    """
    offer_candidates: dict[str, int] = {}
    for match in matches:
        score = _score(match)
        if score is None or score < RULE_SCORE:
            continue
        offer_id = str(match.get("offer_id") or "")
        if offer_id:
            offer_candidates[offer_id] = offer_candidates.get(offer_id, 0) + 1
    return {"offer_candidates": offer_candidates}


def score_bucket(score: float | None) -> str:
    """The score buckets the checkpoint report uses."""
    if score is None:
        return "unknown"
    if score >= 0.86:
        return "gte_0.86"
    if score >= 0.75:
        return "0.75_0.86"
    if score >= 0.55:
        return "0.55_0.75"
    if score >= 0.40:
        return "0.40_0.55"
    return "lt_0.40"
