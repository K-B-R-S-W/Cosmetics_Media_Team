"""Automatic review rules (CHECKPOINT 11 A, extended by CHECKPOINT 11B Step 0).

Applied to every candidate as it is persisted, and once to the existing rows by
``scripts/product_intel_apply_rules.py``.

  1. both sides have a valid GTIN
       equal   -> accepted, barcode_verified
       differ  -> rejected, barcode_conflict
  2. identical normalised name after country/edition stripping (0.5/0.5a)
       identical name + different unit TYPE (ml vs g, pcs vs ml) -> rejected,
           unit_type_conflict (0.6a rule 1)
       identical name + our size stated, their size not stated anywhere, and
           exactly one own variant carries that name -> accepted,
           size_not_stated_name_match (0.6a rule 2, guarded)
       identical name + identical size -> accepted, exact_name (0.6)
  3. otherwise the fuzzy name score decides
       >= RULE_SCORE with no hard conflict and one own candidate -> accepted
       < RULE_SCORE -> rejected below_threshold

Country edition is ignored: a store naming an import edition is not a different
product. Price is never read.

Hard invariants:
  * A row with a human reviewer is never touched.
  * A row whose system decision a person undid is never decided again.
  * Deciding writes the audit row before the match and deletes nothing.
  * Several competitor offers for the SAME own variant are allowed; only an
    offer that maps to more than one own variant is ambiguous.
"""

from __future__ import annotations

from typing import Any, Iterable

from product_intel import experiments, matching, supplement_rules
from product_intel.matching import (
    CONFIDENCE_BARCODE_VERIFIED,
    RULE_SCORE,
    bundle_conflict_for,
    exact_name_match,
    form_conflict_for,
    numbers_conflict,
    size_agreement,
    size_equal_within_family,
    size_tolerance_used,
    unit_type_conflict,
    variant_conflict_for,
)

RULE_BARCODE_DIFFERS = "barcode_differs"
RULE_BARCODE_MATCH = "barcode_match"
RULE_EDITION_MATCH = "edition_match_different_barcode"
RULE_DESCRIPTOR_MATCH = "descriptor_match"
RULE_CONFIRM_NAME = "name_confirmed"
RULE_EXACT_NAME = "exact_name"
RULE_SIZE_NOT_STATED = "size_not_stated_name_match"
RULE_UNIT_TYPE = "unit_type_conflict"
RULE_EDITION_TIE = "edition_tie"
RULE_BELOW_THRESHOLD = "below_threshold"
RULE_HARD_CONFLICT = "hard_conflict"
# CHECKPOINT 11C 0e.2: a guard held an otherwise accepted pair for a human.
RULE_REVIEW = "review_hold"
# A name-only or unsized match this far from our price is a question, not a
# confirmed comparison (0e.2c/0e.2d).
LARGE_GAP_PCT = 40.0
NAME_ONLY_GAP_PCT = 60.0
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


def edition_match_conditions(
    match: dict[str, Any],
    *,
    own_variant: dict[str, Any],
    offer: dict[str, Any],
) -> dict[str, bool]:
    """The edition/descriptor conditions, one flag each, so a failure is nameable.

    D1 as amended by D7 and D8 (owner decisions, CHECKPOINT 11B-3):

        same_brand            the same normalised brand on both sides
        size_ok              equal under D7: within 2% inside one unit family,
                             or the unit-label rule when the families differ
        no_bundle_conflict   not a set/kit against a single item
        no_number_conflict   SPF, percentages and other numbers agree when both
                             sides state them
        no_variant_conflict  shade/scent/gender/age agree when both sides state
                             them
        no_form_conflict     no cream against oil, and so on
        no_ingredient_conflict  two different named actives are two products
        has_evidence         the pair is closer than "nothing in common": the
                             names share a real word, or the pair is an
                             exact-name match

    D7/D8 replaced D1's "identical names" and "exactly equal size". A descriptor
    word added or dropped is no longer disqualifying, but every hard check above
    still has to hold, and a one-sided number or variant word must reach the
    audit file (``descriptor_evidence`` records them).
    """
    from product_intel.normalise import brand_key

    our_brand = brand_key(own_variant.get("brand_key") or own_variant.get("brand_raw") or "")
    their_brand = brand_key(offer.get("brand_key") or offer.get("brand_raw") or "")
    number_state = str((match.get("evidence") or {}).get("numbers") or "")
    return {
        "same_brand": bool(our_brand) and our_brand == their_brand,
        "size_ok": size_condition_d7(own_variant, offer),
        "no_bundle_conflict": not bundle_conflict_for(own_variant, offer),
        "no_number_conflict": not numbers_conflict(number_state),
        "no_variant_conflict": not matching.variant_conflict_d8(own_variant, offer),
        "no_form_conflict": not form_conflict_for(own_variant, offer)
        and not matching.form_conflict_d8(own_variant, offer),
        "no_ingredient_conflict": not matching.ingredient_mismatch(own_variant, offer)
        and not matching.one_sided_ingredient(own_variant, offer),
        # D8 allows a descriptor to be ADDED or DROPPED, never SUBSTITUTED. With
        # the noise words removed, the remaining identity words must be identical
        # or the pair is a different product line (Hydro Boost vs Bright Boost).
        "no_substituted_words": matching.descriptor_content_matches(own_variant, offer),
        "has_evidence": bool(exact_name_match(own_variant, offer)) or matching.descriptor_content_matches(
            own_variant, offer
        ),
    }


def size_condition_d7(own_variant: dict[str, Any], offer: dict[str, Any]) -> bool:
    """D7 in one place: the size condition an edition/descriptor pair needs.

    * same unit family: within 2% is equal (236/237ml, 680/685ml, 454/453g);
    * different unit family (ml against g): the unit-label rule decides, and it
      already requires identical normalised names and numbers within 10%;
    * one side states no size: not equal here — that is the guarded
      ``size_not_stated_name_match`` rule (D2), which has its own guard.
    """
    our_sizes = matching._sizes(own_variant)
    their_sizes = matching._sizes(offer)
    if not our_sizes or not their_sizes:
        return False
    if size_equal_within_family(own_variant, offer):
        return True
    return unit_label_relation_safe(own_variant, offer)


def unit_label_relation_safe(own_variant: dict[str, Any], offer: dict[str, Any]) -> bool:
    """True when the only size difference is a g/ml label on the same bottle."""
    from product_intel.matching import _sizes as sizes_of
    from product_intel.normalise import unit_label_relation

    our_families = {matching._unit_family(size) for size in sizes_of(own_variant) if size.get("unit")}
    their_families = {matching._unit_family(size) for size in sizes_of(offer) if size.get("unit")}
    our_families.discard("")
    their_families.discard("")
    if not our_families or not their_families or (our_families & their_families):
        return False
    relations = {
        unit_label_relation(left, right)
        for left in sizes_of(own_variant)
        for right in sizes_of(offer)
    }
    # The unit-label rule itself requires identical names and numbers within 10%.
    return "label_noise" in relations


def descriptor_evidence(own_variant: dict[str, Any], offer: dict[str, Any]) -> dict[str, Any]:
    """What D7/D8 relaxed for this pair, recorded on the accepted row.

    The owner asked for the tolerance used and any one-sided number or variant
    word to be stored with the evidence, so a reviewer can see why a pair that
    is not word-for-word identical was accepted.
    """
    tolerance = None
    try:
        tolerance = size_tolerance_used(own_variant, offer)
    except Exception:  # pragma: no cover - defensive, never expected
        tolerance = None
    one_sided = {}
    try:
        one_sided = matching.one_sided_terms(own_variant, offer)
    except Exception:  # pragma: no cover - defensive, never expected
        one_sided = {}
    return {
        "size_tolerance_pct": tolerance,
        "names_identical": bool(exact_name_match(own_variant, offer)),
        "one_sided_numbers": {
            "ours": one_sided.get("numbers_only_ours") or [],
            "theirs": one_sided.get("numbers_only_theirs") or [],
        },
        "one_sided_variants": one_sided.get("variant_words") or {},
    }


def edition_match_failure(conditions: dict[str, bool]) -> str | None:
    """The first D1 condition that failed, or None when all hold."""
    for name, passed in conditions.items():
        if not passed:
            return name
    return None


def decide_barcode(
    match: dict[str, Any],
    *,
    own_variant: dict[str, Any] | None = None,
    offer: dict[str, Any] | None = None,
) -> RuleOutcome | None:
    """Rule 1 and rule 2: the barcode decides whenever both sides have one.

    When the barcodes differ, ``EDITION_MATCH_RULE`` (D1, owner decision, off by
    default) may accept the pair as one product with an edition badge, but only
    when every D1 condition holds. Anything else keeps the veto.
    """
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

    if experiments.EDITION_MATCH_RULE and own_variant and offer:
        conditions = edition_match_conditions(match, own_variant=own_variant, offer=offer)
        if edition_match_failure(conditions) is None:
            edition = str(
                own_variant.get("country_edition")
                or own_variant.get("edition")
                or "not stated"
            )
            return RuleOutcome(
                "accept",
                rule=RULE_EDITION_MATCH,
                reason=_legacy_reason("edition_match_different_barcode"),
                detail="edition_match_different_barcode",
                note=(
                    f"{SYSTEM_PREFIX}{RULE_EDITION_MATCH}: same product, edition "
                    f"'{edition}'; barcodes differ ({ours_value} vs {theirs_value})"
                ),
                state="accepted",
                confidence="confirmed",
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
        "unit_type_conflict",
        "exact_name",
        "size_not_stated_name_match",
        "edition_tie",
        "edition_match_different_barcode",
        "descriptor_match",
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


def _accepted(rule: str, detail: str, note: str) -> RuleOutcome:
    return RuleOutcome(
        "accept",
        rule=rule,
        reason=_legacy_reason(detail),
        detail=detail,
        note=note,
        state="accepted",
        confidence="confirmed",
    )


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
    current_state = str(match.get("state") or "")
    if current_state not in DECIDABLE_STATES:
        return NO_CHANGE

    outcome = _decide(
        match,
        own_variant=own_variant,
        offer=offer,
        store_candidates=store_candidates,
    )

    # CHECKPOINT 11C 0e.2: guards that apply to every accept, whatever path
    # produced it. A duration disagreement on both sides, or a variant-line word
    # on one side only, sends the pair to the Review Queue instead of accepting
    # it. Neither guard can ever move an accept to rejected, so nothing is lost.
    if outcome.action == "accept":
        guarded = _guard_accept(match, own_variant=own_variant, offer=offer, outcome=outcome)
        if guarded is not None:
            outcome = guarded

    # A rejected row may be ACCEPTED when a corrected rule now recognises the
    # pair, but it must never be moved back to pending: that would reopen
    # thousands of settled rejections into the review queue. The queue only ever
    # grows from new candidates and from evidence-driven re-review.
    if current_state == "rejected" and outcome.action == "pending":
        return NO_CHANGE
    return NO_CHANGE if _already(outcome, match) else outcome


def _barcode_equal(match: dict[str, Any]) -> bool:
    barcode = _barcode(match)
    ours = str(barcode.get("ours") or "")
    theirs = str(barcode.get("theirs") or "")
    return bool(
        barcode.get("ours_valid") and barcode.get("theirs_valid") and ours and ours == theirs
    )


def _guard_accept(
    match: dict[str, Any],
    *,
    own_variant: dict[str, Any],
    offer: dict[str, Any],
    outcome: RuleOutcome,
) -> RuleOutcome | None:
    """0e.2: hold an accept when a guard says the pair needs a human.

    Order matters. A duration disagreement is the strongest signal, then a
    one-sided variant-line word, then a large price gap. The price gap is only
    read for the hold decision; it never affects a match choice.
    """
    if not own_variant or not offer:
        return None
    equal_barcode = _barcode_equal(match)

    if matching.duration_conflict(own_variant, offer):
        return RuleOutcome(
            "pending",
            rule=RULE_REVIEW,
            reason=_legacy_reason("ambiguous_name"),
            detail="review_duration_conflict",
            note=(
                f"{SYSTEM_PREFIX}{RULE_REVIEW}: both sides state a different "
                f"duration ({_duration_text(own_variant)} vs {_duration_text(offer)})"
            ),
        )

    if not equal_barcode:
        # D14: only a genuine line discriminator holds the pair. Marketing words
        # ("plus", "restoring", "daily") do not, and an axis word blocks only when
        # the rest of the name is identical once that word is removed.
        words = matching.narrow_variant_line_conflict(own_variant, offer)
        if words:
            return RuleOutcome(
                "pending",
                rule=RULE_REVIEW,
                reason=_legacy_reason("ambiguous_name"),
                detail="review_variant_line_word",
                note=(
                    f"{SYSTEM_PREFIX}{RULE_REVIEW}: variant-line word on one side "
                    f"only ({', '.join(sorted(words))})"
                ),
            )

    if not equal_barcode and supplement_rules.strength_one_sided(
        own_variant.get("title"), offer.get("title")
    ):
        return RuleOutcome(
            "pending",
            rule=RULE_REVIEW,
            reason=_legacy_reason("ambiguous_name"),
            detail="review_variant_line_word",
            note=f"{SYSTEM_PREFIX}{RULE_REVIEW}: only one side states the strength (mg, mcg or IU)",
        )

    if not equal_barcode:
        ingredients = supplement_rules.one_sided_ingredients(
            own_variant.get("title"), offer.get("title")
        )
        if ingredients:
            return RuleOutcome(
                "pending",
                rule=RULE_REVIEW,
                reason=_legacy_reason("ambiguous_name"),
                detail="review_variant_line_word",
                note=(
                    f"{SYSTEM_PREFIX}{RULE_REVIEW}: ingredient named on one side only "
                    f"({', '.join(ingredients)})"
                ),
            )

    if not equal_barcode and supplement_rules.form_disagrees(
        own_variant.get("title"), offer.get("title")
    ):
        return RuleOutcome(
            "pending",
            rule=RULE_REVIEW,
            reason=_legacy_reason("ambiguous_name"),
            detail="review_variant_line_word",
            note=f"{SYSTEM_PREFIX}{RULE_REVIEW}: one side says tablets and the other capsules",
        )

    if not equal_barcode and supplement_rules.pack_unstated(
        own_variant.get("title"), offer.get("title")
    ):
        return RuleOutcome(
            "pending",
            rule=RULE_REVIEW,
            reason=_legacy_reason("ambiguous_name"),
            detail="size_unknown",
            note=f"{SYSTEM_PREFIX}{RULE_REVIEW}: the competitor does not say how many or how much is in the pack",
        )

    gap = _gap_pct(own_variant, offer)
    if gap is not None and abs(gap) > LARGE_GAP_PCT:
        if not equal_barcode:
            # 0e.2c is checked BEFORE 0e.2d. An unsized match at 62% exceeds both
            # thresholds, and "the competitor lists no size" is the more specific,
            # more actionable reason, so it must win. A gap of this size on an
            # unsized pair is exactly the Cosrx case the owner routed.
            if outcome.detail == "size_not_stated_name_match":
                return RuleOutcome(
                    "pending",
                    rule=RULE_REVIEW,
                    reason=_legacy_reason("ambiguous_name"),
                    detail="review_unsized_large_gap",
                    note=(
                        f"{SYSTEM_PREFIX}{RULE_REVIEW}: competitor lists no size "
                        f"and the price gap is {gap:.1f}%"
                    ),
                )
            if abs(gap) > NAME_ONLY_GAP_PCT:
                return RuleOutcome(
                    "pending",
                    rule=RULE_REVIEW,
                    reason=_legacy_reason("ambiguous_name"),
                    detail="review_large_gap_name_only",
                    note=(
                        f"{SYSTEM_PREFIX}{RULE_REVIEW}: name-only match with a "
                        f"{gap:.1f}% price gap"
                    ),
                )
    return None


def _duration_text(row: dict[str, Any]) -> str:
    claims = sorted(matching.duration_claims(row))
    return ", ".join(f"{claim:g}h" for claim in claims) or "none"


def _gap_pct(ours: dict[str, Any], theirs: dict[str, Any]) -> float | None:
    """The competitor price against ours, as a percentage. Read only.

    Returns None when either price is missing or non-positive, so the guard
    cannot act on absent data.
    """
    our_price = ours.get("effective_price_lkr")
    their_price = theirs.get("effective_price_lkr")
    try:
        our_value = float(our_price)
        their_value = float(their_price)
    except (TypeError, ValueError):
        return None
    if our_value <= 0 or their_value <= 0:
        return None
    return (their_value - our_value) / our_value * 100


def _decide(
    match: dict[str, Any],
    *,
    own_variant: dict[str, Any],
    offer: dict[str, Any],
    store_candidates: dict[str, Any] | None = None,
) -> RuleOutcome:
    """The rule decision itself, before the state-transition guard."""
    barcode_outcome = decide_barcode(match, own_variant=own_variant, offer=offer)
    if barcode_outcome is not None:
        return barcode_outcome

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
        return outcome

    score = _score(match)
    if score is None:
        return NO_CHANGE

    counts = store_candidates or {}
    offer_counts = counts.get("offer_candidates") or {}
    # 1c.2: ambiguity is counted over own-variant GROUPS, not rows. Two of our
    # rows for the same product (regional editions, same name and size) are one
    # product, so an offer reaching both is not ambiguous.
    offer_group_counts = counts.get("offer_group_counts") or {}
    family_counts = counts.get("family_candidates") or {}
    offer_id = str(match.get("offer_id") or "")
    identical_name = bool(own_variant and offer and exact_name_match(own_variant, offer))
    family_key = _family_key(own_variant) if own_variant else ""
    # A second candidate is only a real ambiguity when it is a DIFFERENT product.
    # Two own variants of one edition family (same name, same size, edition only)
    # are duplicates of one product, so the fan-out is not ambiguous.
    family_size = family_counts.get(family_key) or 0
    distinct_groups = offer_group_counts.get(offer_id, offer_counts.get(offer_id, 0))
    offer_ambiguous = distinct_groups > max(1, family_size)

    if identical_name:
        # 0.6a rule 1: the same name with a different unit TYPE is a different
        # product. Rejected, never queued.
        if unit_type_conflict(own_variant, offer):
            outcome = RuleOutcome(
                "reject",
                rule=RULE_UNIT_TYPE,
                reason=_legacy_reason("unit_type_conflict"),
                detail="unit_type_conflict",
                note=(
                    f"{SYSTEM_PREFIX}{RULE_UNIT_TYPE}: same name, "
                    f"{_size_text(own_variant)} against {_size_text(offer)}"
                ),
                state="rejected",
            )
            return outcome

        size_state = size_agreement(own_variant, offer)

        # 0.6: identical name and identical size is the same product, whatever
        # the fuzzy score says. The 0.86 threshold is untouched for every other
        # pair. When several own variants are identical after country stripping,
        # this is an edition family (0.5b) and the cause says so.
        #
        # An identical name is NOT enough when the offer also maps to a second
        # own variant at the threshold: that is a real choice between two of our
        # products, so it stays a question.
        if size_state is True and not offer_ambiguous:
            family = counts.get("family_candidates") or {}
            family_key = _family_key(own_variant)
            tie = bool(family_key) and (family.get(family_key) or 0) > 1
            outcome = _accepted(
                RULE_EDITION_TIE if tie else RULE_EXACT_NAME,
                "edition_tie" if tie else "exact_name",
                (
                    f"{SYSTEM_PREFIX}{RULE_EDITION_TIE}: identical name and size, "
                    f"one of {family.get(family_key, 0)} own variants that differ only by country edition"
                    if tie
                    else f"{SYSTEM_PREFIX}{RULE_EXACT_NAME}: identical normalised name and size"
                ),
            )
            return outcome

        # 0.6a rule 2: we state a size, they state none anywhere. The owner
        # checked these and they were the same product, guarded so an unsized
        # offer that could be any of several sizes stays a question.
        if size_state is None and _our_size_only_missing(own_variant, offer):
            name_counts = counts.get("name_candidates") or {}
            occurrences = name_counts.get(_canonical_key(own_variant)) or 0
            if occurrences == 1:
                outcome = _accepted(
                    RULE_SIZE_NOT_STATED,
                    "size_not_stated_name_match",
                    f"{SYSTEM_PREFIX}{RULE_SIZE_NOT_STATED}: identical name, our size {_size_text(own_variant)}, theirs not stated",
                )
                return outcome
            if str(match.get("decision_detail") or "") != "size_unknown":
                return RuleOutcome(
                    "pending",
                    rule=RULE_SIZE_NOT_STATED,
                    reason=_legacy_reason("size_unknown"),
                    detail="size_unknown",
                    note=(
                        f"identical name but {occurrences} own variants share it; "
                        "an unsized offer could be any of them"
                    ),
                )
            return NO_CHANGE

    counts = store_candidates or {}
    offer_counts = counts.get("offer_candidates") or {}
    # 1c.2: the same group-aware count as above, so a duplicate own row no longer
    # turns a clear match into a question.
    offer_group_counts = counts.get("offer_group_counts") or {}
    offer_id = str(match.get("offer_id") or "")
    distinct_groups = offer_group_counts.get(offer_id, offer_counts.get(offer_id, 0))
    if distinct_groups > 1:
        outcome = RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason=_legacy_reason("ambiguous_name"),
            detail="ambiguous_name",
            note=(
                f"score {score:.4f} but this offer maps to "
                f"{distinct_groups} distinct own products at >= {RULE_SCORE}"
            ),
        )
        return outcome

    # D8 (owner decision, CHECKPOINT 11B-3): a descriptor-only difference at or
    # above the threshold is the same product when every hard check holds. The
    # threshold is not lowered, and an equality of ONE side's missing number or
    # variant word is allowed but recorded on the evidence and in the audit file.
    if experiments.DESCRIPTOR_MATCH_RULE and score >= RULE_SCORE and not identical_name:
        conditions = edition_match_conditions(match, own_variant=own_variant, offer=offer)
        failure = edition_match_failure(conditions)
        if failure is None:
            return _accepted(
                RULE_DESCRIPTOR_MATCH,
                "descriptor_match",
                (
                    f"{SYSTEM_PREFIX}{RULE_DESCRIPTOR_MATCH}: score {score:.4f}, "
                    f"descriptor-only difference, all hard checks pass"
                ),
            )

    if size_agreement(own_variant, offer) is None:
        return RuleOutcome(
            "pending",
            rule=RULE_CONFIRM_NAME,
            reason=_legacy_reason("size_unknown"),
            detail="size_unknown",
            note=f"score {score:.4f}; one side states no size",
        )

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

    # D8's hard checks also guard the ordinary >= 0.86 path when the descriptor
    # rule is on. A high score is not evidence that a dropped or added ACTIVE is
    # the same product: "Zero Pore One Day Peptide Serum" against "Zero Pore
    # One-Day Serum" scores well above the threshold but claims a different
    # formulation. The owner named that pair as doubtful and it stays pending.
    if experiments.DESCRIPTOR_MATCH_RULE and not identical_name:
        if matching.one_sided_ingredient(own_variant, offer) or matching.ingredient_mismatch(
            own_variant, offer
        ):
            return RuleOutcome(
                "pending",
                rule=RULE_CONFIRM_NAME,
                reason=_legacy_reason("ambiguous_name"),
                detail="ambiguous_name",
                note=(
                    f"score {score:.4f} but one side names an active the other "
                    "does not; a dropped or different active is not a descriptor"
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
    return outcome


def _canonical_key(row: dict[str, Any]) -> str:
    """A key that groups own variants by brand + normalised name without size."""
    from product_intel.matching import exact_name_key

    return exact_name_key(row)


def _family_key(row: dict[str, Any]) -> str:
    """Brand + name + size, so two variants that differ only by edition share it."""
    from product_intel.matching import edition_family_key

    return edition_family_key(row)


def _size_text(row: dict[str, Any]) -> str:
    from product_intel.matching import size_text

    return size_text(row)


def _our_size_only_missing(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """We state a size and the competitor states none anywhere (0.6a rule 2)."""
    from product_intel.matching import size_state_pair

    return size_state_pair(ours, theirs) == "ours_only"


def candidate_counts(
    matches: Iterable[dict[str, Any]],
    own_variants_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    """Count candidates per competitor offer, inside one store.

    Two counts, because they answer two different questions:

    ``offer_candidates``  how many own variants this competitor listing maps to.
                          More than one means the listing is ambiguous.
    ``name_candidates``   how many of OUR variants share one canonical name
                          (brand + normalised name, size removed). Used by the
                          0.6a rule-2 guard: a single-match name may take an
                          unsized offer, a name shared by several sizes may not.

    Only the offer side matters for ambiguity: several competitor listings for
    one own variant are duplicate listings and are fine.
    """
    from product_intel.matching import exact_name_key, own_variant_group_key

    offer_candidates: dict[str, int] = {}
    offer_groups: dict[str, set[str]] = {}
    for match in matches:
        score = _score(match)
        if score is None or score < RULE_SCORE:
            continue
        offer_id = str(match.get("offer_id") or "")
        if offer_id:
            offer_candidates[offer_id] = offer_candidates.get(offer_id, 0) + 1
            # 1c.2: an own-variant GROUP, computed at read time from the variant
            # row. Our catalogue legitimately holds several rows for one product
            # (regional editions with different barcodes, same name and size), and
            # a competitor listing that reaches two of them is not ambiguous: it
            # is one product we hold twice. Counting distinct groups instead of
            # rows is what makes those 16 ambiguous rows resolvable without
            # rewriting or deleting a single own row.
            variant = (own_variants_by_id or {}).get(str(match.get("own_variant_id")))
            if variant is not None:
                offer_groups.setdefault(offer_id, set()).add(own_variant_group_key(variant))

    offer_group_counts: dict[str, int] = {
        offer_id: len(groups) for offer_id, groups in offer_groups.items()
    }

    name_candidates: dict[str, int] = {}
    family_candidates: dict[str, int] = {}
    for row in (own_variants_by_id or {}).values():
        key = exact_name_key(row)
        if key:
            name_candidates[key] = name_candidates.get(key, 0) + 1
        family = _family_key(row)
        if family:
            family_candidates[family] = family_candidates.get(family, 0) + 1

    return {
        "offer_candidates": offer_candidates,
        "offer_group_counts": offer_group_counts,
        "name_candidates": name_candidates,
        "family_candidates": family_candidates,
    }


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
