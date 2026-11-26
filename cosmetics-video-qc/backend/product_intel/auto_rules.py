"""Automatic review rules (CHECKPOINT 9 section B).

Applied to every candidate as it is persisted, and once to the existing rows by
``scripts/product_intel_apply_rules.py``.

  rule 1  auto-reject   both sides have a valid GTIN and the GTINs differ
  rule 2  no change     both valid GTINs are equal (already barcode_verified)
  rule 3  auto-confirm  at most one side has a valid GTIN, and every condition
                        in ``RULE3`` holds, including a unique candidate on both
                        sides inside the store

Hard invariants:
  * Price is never read. The evidence contains no price and this module adds
    none.
  * A row with a human reviewer is never touched.
  * A row whose system decision a person undid is never decided again.
  * Deciding writes the match and an audit row; nothing is deleted.
"""

from __future__ import annotations

from typing import Any, Iterable

from product_intel.matching import (
    CONFIDENCE_BARCODE_VERIFIED,
    RULE_SCORE,
    edition_relation,
    form_conflict_for,
    size_agreement,
)

RULE_BARCODE_DIFFERS = "barcode_differs"
RULE_CONFIRM_NAME = "name_confirmed"
SYSTEM_PREFIX = "system:rule:"

# product_intel_review_decisions.reviewer_id is NOT NULL (migration 036) and it
# is a UUID, so a rule cannot write "system:rule:<name>" there. Dropping the
# NOT NULL would not be additive, so a system decision stores this all-zero
# sentinel and is identified by reviewer_kind = 'system' plus system_rule.
SYSTEM_REVIEWER_ID = "00000000-0000-0000-0000-000000000000"

# State pairs the rules can act on. Anything a person already decided is out.
DECIDABLE_STATES = ("pending",)


class RuleOutcome:
    """What the rules decided for one match row."""

    __slots__ = ("action", "rule", "reason", "note", "state", "confidence")

    def __init__(self, action, *, rule=None, reason=None, note=None, state=None, confidence=None):
        self.action = action
        self.rule = rule
        self.reason = reason
        self.note = note
        self.state = state
        self.confidence = confidence

    def as_dict(self) -> dict[str, Any]:
        return {
            "action": self.action,
            "rule": self.rule,
            "reason": self.reason,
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


def _has_valid_gtin(side: dict[str, Any]) -> bool:
    return bool(side.get("valid"))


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

        {
          "offer_candidates": {offer_id: count of own variants at >= 0.86},
          "variant_candidates": {own_variant_id: count of offers at >= 0.86},
        }
    """
    if is_human_decided(match) or was_undone(match):
        return NO_CHANGE

    # Rule 2 first: an equal barcode pair is already verified and never changes.
    if str(match.get("confidence") or "") == CONFIDENCE_BARCODE_VERIFIED:
        return NO_CHANGE

    evidence = match.get("evidence") or {}
    barcode = evidence.get("barcode") or {}
    ours_valid = bool(barcode.get("ours_valid"))
    theirs_valid = bool(barcode.get("theirs_valid"))
    ours_value = str(barcode.get("ours") or "")
    theirs_value = str(barcode.get("theirs") or "")

    # Rule 1: two different valid GTINs are never the same product.
    if ours_valid and theirs_valid and ours_value and theirs_value and ours_value != theirs_value:
        return RuleOutcome(
            "reject",
            rule=RULE_BARCODE_DIFFERS,
            reason="barcode_conflict",
            note=f"{SYSTEM_PREFIX}{RULE_BARCODE_DIFFERS}: valid barcodes differ "
            f"({ours_value} vs {theirs_value})",
            state="rejected",
        )

    # Rule 3: at most one side has a valid GTIN.
    if ours_valid and theirs_valid:
        return NO_CHANGE

    if str(match.get("state") or "") not in DECIDABLE_STATES:
        return NO_CHANGE
    if str(match.get("reason") or "") == "barcode_conflict":
        return NO_CHANGE

    score = _score(match)
    if score is None:
        return NO_CHANGE
    if not (score >= RULE_SCORE):
        return RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason="below_threshold",
            note=f"score {score:.4f} < {RULE_SCORE}",
        )

    # Everything below here can block rule 3.
    block = _rule3_block(match, own_variant=own_variant, offer=offer)
    if block:
        if block == "ambiguous_name":
            return RuleOutcome(
                "pending",
                rule=RULE_CONFIRM_NAME,
                reason="ambiguous_name",
                note=f"score {score:.4f} but more than one candidate at >= {RULE_SCORE}",
            )
        return RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason=block,
            note=f"score {score:.4f} blocked by {block}",
        )

    counts = store_candidates or {}
    offer_counts = counts.get("offer_candidates") or {}
    variant_counts = counts.get("variant_candidates") or {}
    offer_id = str(match.get("offer_id") or "")
    own_id = str(match.get("own_variant_id") or "")
    store_id = str(match.get("store_id") or "")
    variant_key = f"{store_id}:{own_id}"
    if offer_counts.get(offer_id, 0) != 1 or variant_counts.get(variant_key, 0) != 1:
        return RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason="ambiguous_name",
            note=(
                f"score {score:.4f} but {offer_counts.get(offer_id, 0)} own candidates and "
                f"{variant_counts.get(variant_key, 0)} store candidates at >= {RULE_SCORE}"
            ),
        )

    return RuleOutcome(
        "accept",
        rule=RULE_CONFIRM_NAME,
        reason="confirmed_by_rule",
        note=f"{SYSTEM_PREFIX}{RULE_CONFIRM_NAME}: score {score:.4f}, unique candidate, no conflict",
        state="accepted",
        confidence="confirmed",
    )


def _rule3_block(
    match: dict[str, Any],
    *,
    own_variant: dict[str, Any],
    offer: dict[str, Any],
) -> str | None:
    """Why rule 3 must not confirm this row, or None when it may."""
    evidence = match.get("evidence") or {}

    # Same brand key. Two different brands never reach here (build_candidate
    # drops them), but a missing key on one side is not an agreement.
    our_brand = str(evidence.get("brand", {}).get("ours") or "").strip().lower()
    their_brand = str(evidence.get("brand", {}).get("theirs") or "").strip().lower()
    if not our_brand or not their_brand or our_brand != their_brand:
        return "brand_mismatch"

    # Size must agree exactly; a missing or ambiguous size is not an agreement.
    size_state = size_agreement(own_variant, offer)
    if size_state is not True:
        return "size_not_exact"

    # Variant, shade, bundle and product-form conflicts.
    variant = evidence.get("variant") or {}
    if variant.get("ours") or variant.get("theirs"):
        if str(variant.get("ours") or "").strip().lower() != str(variant.get("theirs") or "").strip().lower():
            return "variant_conflict"
    numbers = str(evidence.get("numbers") or "")
    if numbers not in ("", "equal"):
        return "number_conflict"
    if evidence.get("bundle_conflict"):
        return "bundle_conflict"
    if form_conflict_for(own_variant, offer):
        return "form_conflict"

    # Country edition must not be a mismatch or unverified.
    edition = str((evidence.get("edition") or {}).get("relation") or "")
    if edition == "mismatch":
        return "edition_mismatch"
    if edition == "unverified":
        return "edition_unverified"
    if edition == "":
        return "edition_not_stated"
    if edition_relation(own_variant, offer) in ("mismatch", "unverified"):
        return "edition_unverified"
    return None


def candidate_counts(
    matches: Iterable[dict[str, Any]],
) -> dict[str, dict[str, int]]:
    """Count >= RULE_SCORE candidates per offer and per own variant *in a store*.

    The spec's uniqueness test is "inside the store": this competitor offer has
    exactly one own-variant candidate, and this own variant has exactly one
    candidate in that store. Counting an own variant across every store would
    make a product that appears in 12 stores look ambiguous everywhere, which is
    not what the rule says. ``variant_candidates`` is therefore keyed
    ``"<store_id>:<own_variant_id>"``.
    """
    offer_candidates: dict[str, int] = {}
    variant_candidates: dict[str, int] = {}
    for match in matches:
        score = _score(match)
        if score is None or score < RULE_SCORE:
            continue
        offer_id = str(match.get("offer_id") or "")
        own_id = str(match.get("own_variant_id") or "")
        store_id = str(match.get("store_id") or "")
        if offer_id:
            offer_candidates[offer_id] = offer_candidates.get(offer_id, 0) + 1
        if own_id and store_id:
            key = f"{store_id}:{own_id}"
            variant_candidates[key] = variant_candidates.get(key, 0) + 1
    return {"offer_candidates": offer_candidates, "variant_candidates": variant_candidates}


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
