"""CHECKPOINT 11B-2 / Step 0b read-only analyses.

One script, one JSON, no writes:

  0b.0   the unit-label redesign: the 47 unit_type_conflict rows and EVERY
         current unit-class-mismatch pair, under the old and new rule; the 26
         barcode-accepted ml-vs-g pairs must survive unchanged.
  0b.0b  normalisation v2 re-scored over every both-barcode pair.
  0b.0c  size tolerance: 2% and the 0.5 g/ml absolute rule for small sizes.
  0b.1   classification of the 0.12 false positives, with both precision
         figures and the filter difference against the owner's count.
  0b.2   classification of the false negatives and the proposed fixes.
  0b.4   the barcode-veto report: identical titles + equal size + different
         barcodes, by brand and store, with options A and B.
  0b.5   the bundle rule against current accepted matches, the 40 gaps, and the
         barcode-equal bundle-looking pairs for review.
  0b.7   accepted-by-name-only pairs with a gap above 40%.
  0b.8   ten raw unsized examples per store.
  0b.9   the deduplicated golden set v2 CSV.

    python scripts/product_intel_step0b_analysis.py
"""

from __future__ import annotations

import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.matching import (  # noqa: E402
    accepts_match,
    bundle_conflict_for,
    exact_name_match,
    size_agreement,
    size_text,
    unit_type_conflict,
)
from product_intel.normalise import (  # noqa: E402
    bundle_marker,
    canonical_name,
    canonical_name_v2,
    product_type_set,
    product_type_sets_conflict,
    strip_edition,
    tokenise,
)

OUT = Path("E:/kilo-tmp/checkpoint11b2")
GOLDEN_V2 = OUT / "golden_set_v2.csv"


def _score(match: dict) -> float | None:
    value = ((match.get("evidence") or {}).get("name") or {}).get("score")
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _barcodes(match: dict) -> tuple[str, str, bool, bool]:
    barcode = (match.get("evidence") or {}).get("barcode") or {}
    return (
        str(barcode.get("ours") or ""),
        str(barcode.get("theirs") or ""),
        bool(barcode.get("ours_valid")),
        bool(barcode.get("theirs_valid")),
    )


def _sizes(row: dict) -> list[dict]:
    from product_intel.matching import _sizes as sizes_of

    return sizes_of(row)


def parse_sizes_report(title: str) -> list[dict]:
    from product_intel.normalise import parse_sizes

    return parse_sizes(title)


def _same_unit_family(left: list[dict], right: list[dict]) -> bool:
    from product_intel.matching import _unit_family

    left_families = {_unit_family(size) for size in left if size.get("unit")}
    right_families = {_unit_family(size) for size in right if size.get("unit")}
    left_families.discard("")
    right_families.discard("")
    return bool(left_families & right_families)


def _unit_class_pair(ours: dict, theirs: dict) -> bool:
    """Do the two rows use different unit classes (g-family vs ml-family)?"""
    from product_intel.normalise import UNIT_MAP
    import re

    def families(row):
        found = set()
        for size in _sizes(row):
            unit = re.sub(r"[\s.]", "", str(size.get("unit") or "").lower())
            family, _factor = UNIT_MAP.get(unit, ("", 0.0))
            if family and family != "count":
                found.add(family)
        return found

    left = families(ours)
    right = families(theirs)
    if not left or not right:
        return False
    return not (left & right)


def _numbers_close(ours: dict, theirs: dict, tolerance: float) -> bool:
    from product_intel.normalise import UNIT_MAP
    import re

    def base_sizes(row):
        values = []
        for size in _sizes(row):
            unit = re.sub(r"[\s.]", "", str(size.get("unit") or "").lower())
            _family, factor = UNIT_MAP.get(unit, ("", 0.0))
            if factor:
                values.append(float(size.get("value") or 0) * factor)
        return values

    left = base_sizes(ours)
    right = base_sizes(theirs)
    return any(
        a > 0 and b > 0 and abs(a - b) <= tolerance * max(a, b) for a in left for b in right
    )


def _new_unit_outcome(ours: dict, theirs: dict, match: dict) -> str:
    """0b.0 under the proposed rule, without touching the live switch.

    0b.0d: an equal valid barcode is never overridden, so a barcode-equal pair
    is reported as decided by the barcode even when its size labels differ.
    """
    from product_intel.normalise import unit_label_relation

    ours_barcode, theirs_barcode, ours_valid, theirs_valid = _barcodes(match)
    if ours_valid and theirs_valid and ours_barcode == theirs_barcode:
        return "barcode_decides"
    relations = {unit_label_relation(a, b) for a in _sizes(ours) for b in _sizes(theirs)}
    if "exact" in relations:
        return "compatible"
    if "label_noise" in relations:
        return "unit_label_noise"
    if "different" in relations:
        return "reject"
    return "unknown"


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    domains = {sid: row.get("domain") for sid, row in stores.items()}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)

    def pair(match):
        return (
            variants.get(str(match.get("own_variant_id"))) or {},
            offers.get(str(match.get("offer_id"))) or {},
        )

    # ------------------------------------------------------------------ 0b.0
    unit_rows = []
    unit_class_all = []
    barcode_equal_unit_mismatch = 0
    barcode_equal_unit_mismatch_rejected = 0
    for match in matches:
        ours, theirs = pair(match)
        if not ours or not theirs:
            continue
        old_conflict = unit_type_conflict(ours, theirs)
        new_outcome = _new_unit_outcome(ours, theirs, match)
        ours_barcode, theirs_barcode, ours_valid, theirs_valid = _barcodes(match)
        barcode_equal = ours_valid and theirs_valid and ours_barcode == theirs_barcode
        if barcode_equal and _unit_class_pair(ours, theirs):
            barcode_equal_unit_mismatch += 1
            if new_outcome == "reject":
                barcode_equal_unit_mismatch_rejected += 1
        if not _unit_class_pair(ours, theirs):
            continue
        row = {
            "store": domains.get(str(match.get("store_id"))) or "?",
            "state": match.get("state"),
            "detail": match.get("decision_detail") or match.get("reason"),
            "score": _score(match),
            "ours": ours.get("title"),
            "theirs": theirs.get("title"),
            "ours_size": size_text(ours),
            "theirs_size": size_text(theirs),
            "ours_barcode": ours_barcode or None,
            "theirs_barcode": theirs_barcode or None,
            "barcode_equal": barcode_equal,
            "old_outcome": "conflict" if old_conflict else "compatible",
            "new_outcome": new_outcome,
        }
        unit_class_all.append(row)
        if old_conflict:
            unit_rows.append(row)

    def _spread(rows, want, key="store"):
        buckets = defaultdict(list)
        for row in rows:
            buckets[row[key]].append(row)
        picked = []
        queues = [list(items) for _name, items in sorted(buckets.items())]
        while len(picked) < want and any(queues):
            for queue in queues:
                if queue and len(picked) < want:
                    picked.append(queue.pop(0))
        return picked

    unit_summary = {
        "unit_type_conflict_rows_old_rule": len(unit_rows),
        "unit_class_mismatch_pairs_all": len(unit_class_all),
        "old_conflict": sum(1 for row in unit_class_all if row["old_outcome"] == "conflict"),
        "new_compatible": sum(1 for row in unit_class_all if row["new_outcome"] == "compatible"),
        "new_label_noise": sum(1 for row in unit_class_all if row["new_outcome"] == "unit_label_noise"),
        "new_reject": sum(1 for row in unit_class_all if row["new_outcome"] == "reject"),
        "new_unknown": sum(1 for row in unit_class_all if row["new_outcome"] == "unknown"),
        "barcode_equal_pairs_with_unit_mismatch": barcode_equal_unit_mismatch,
        "barcode_equal_pairs_the_new_rule_would_reject": barcode_equal_unit_mismatch_rejected,
        "examples_label_noise": _spread(
            [row for row in unit_class_all if row["new_outcome"] == "unit_label_noise"], 15
        ),
        "examples_reject": _spread(
            [row for row in unit_class_all if row["new_outcome"] == "reject"], 15
        ),
        "examples_compatible_same_class": _spread(
            [row for row in unit_class_all if row["new_outcome"] == "compatible"], 15
        ),
        "all_mismatch_pairs": unit_class_all,
    }

    # --------------------------------------------------------------- 0b.0b/0.0c
    both_barcode_pairs = []
    for match in matches:
        ours, theirs = pair(match)
        if not ours or not theirs:
            continue
        ours_barcode, theirs_barcode, ours_valid, theirs_valid = _barcodes(match)
        if not (ours_valid and theirs_valid):
            continue
        both_barcode_pairs.append((match, ours, theirs, ours_barcode == theirs_barcode))

    def verdict(ours, theirs, normalisation: str, *, strict: bool = False) -> bool:
        """Does the name rule call this pair the same product?

        ``strict`` is the rule exactly as it is applied today (identical
        normalised name AND an exact size agreement). The default is the
        owner's definition, which also counts an edition pair and a
        g/ml-compatible pair as one product.
        """
        previous = experiments.TITLE_NORMALISATION
        experiments.set_flags(title_normalisation=normalisation)
        try:
            size_ok = size_agreement(ours, theirs)
            name_same = exact_name_match(ours, theirs)
        finally:
            experiments.set_flags(title_normalisation=previous)
        if strict:
            return bool(name_same and size_ok is True and not bundle_conflict_for(ours, theirs))
        return bool(name_same and size_ok is not False and not bundle_conflict_for(ours, theirs))

    def confusion(normalisation: str, *, strict: bool = False) -> dict:
        totals = Counter()
        for _match, ours, theirs, barcode_same in both_barcode_pairs:
            says_same = verdict(ours, theirs, normalisation, strict=strict)
            if says_same and barcode_same:
                totals["true_positive"] += 1
            elif says_same and not barcode_same:
                totals["false_positive"] += 1
            elif not says_same and barcode_same:
                totals["false_negative"] += 1
            else:
                totals["true_negative"] += 1
        precision = round(
            100 * totals["true_positive"] / max(1, totals["true_positive"] + totals["false_positive"]),
            1,
        )
        recall = round(
            100 * totals["true_positive"] / max(1, totals["true_positive"] + totals["false_negative"]),
            1,
        )
        return {**totals, "precision_pct": precision, "recall_pct": recall}

    before = confusion("v1")
    after = confusion("v2")
    strict = confusion("v1", strict=True)
    flips_to_same = []
    flips_to_different = []
    for _match, ours, theirs, barcode_same in both_barcode_pairs:
        was = verdict(ours, theirs, "v1")
        now = verdict(ours, theirs, "v2")
        if was == now:
            continue
        row = {
            "store": domains.get(str(_match.get("store_id"))) or "?",
            "ours": ours.get("title"),
            "theirs": theirs.get("title"),
            "barcodes_equal": barcode_same,
            "score": _score(_match),
            "old_canonical": canonical_name(ours.get("title") or ""),
            "new_canonical": canonical_name_v2(ours.get("title") or ""),
        }
        (flips_to_same if now else flips_to_different).append(row)

    # 0b.0c size tolerance, report only.
    def tolerance_effect(tolerance: float, absolute: float) -> dict:
        rescued = 0
        newly_same = 0
        for _match, ours, theirs, barcode_same in both_barcode_pairs:
            if not (exact_name_match(ours, theirs)):
                continue
            close = _numbers_close(ours, theirs, tolerance)
            small = abs(
                (float(_sizes(ours)[0].get("value") or 0) if _sizes(ours) else 0)
                - (float(_sizes(theirs)[0].get("value") or 0) if _sizes(theirs) else 0)
            )
            if barcode_same and close:
                rescued += 1
            if not barcode_same and close and (tolerance > 0.02 or small <= absolute):
                newly_same += 1
        return {"barcode_equal_pairs_within_tolerance": rescued, "barcode_different_pairs_within_tolerance": newly_same}

    tolerance = {
        "two_percent": tolerance_effect(0.02, 0.0),
        "two_percent_and_half_gram_under_30": tolerance_effect(0.02, 0.5),
    }

    # ------------------------------------------------------------------ 0b.1
    false_positives = []
    true_positive_rows = []
    false_negative_rows = []
    false_negative_data = []
    for match, ours, theirs, barcode_same in both_barcode_pairs:
        says_same = verdict(ours, theirs, "v1")
        row = {
            "store": domains.get(str(match.get("store_id"))) or "?",
            "ours": ours.get("title"),
            "theirs": theirs.get("title"),
            "ours_size": size_text(ours),
            "theirs_size": size_text(theirs),
            "ours_barcode": _barcodes(match)[0] or None,
            "theirs_barcode": _barcodes(match)[1] or None,
            "score": _score(match),
            "state": match.get("state"),
            "detail": match.get("decision_detail") or match.get("reason"),
        }
        if says_same and barcode_same:
            true_positive_rows.append(row)
        elif says_same and not barcode_same:
            false_positives.append(row)
        elif not says_same and barcode_same:
            false_negative_rows.append(row)
            false_negative_data.append((match, ours, theirs, row))

    def fp_cause(row: dict) -> str:
        """Why does the name rule say "same" when the two barcodes differ?

        The pair reached the exact-name rule, so the normalised names already
        agreed. The cause is therefore what still differs on top of that: the
        edition words the owner says are one product, a bundle/multi-item set,
        a different product form, or nothing at all (the same product carrying
        two regional barcodes).
        """
        from product_intel.normalise import product_forms

        our_title = row["ours"] or ""
        their_title = row["theirs"] or ""
        our_types = product_type_set(our_title)
        their_types = product_type_set(their_title)
        if our_types != their_types:
            return "bundle_or_multi_item"
        if bundle_marker(our_title) != bundle_marker(their_title):
            return "bundle_marker"
        our_forms = product_forms(our_title)
        their_forms = product_forms(their_title)
        if our_forms != their_forms:
            return "reformulation_or_form"
        if strip_edition(our_title) != strip_edition(their_title):
            return "country_or_edition"
        if canonical_name(our_title) != canonical_name(their_title):
            return "marketing_text_or_wording"
        # The normalised names (and therefore the sizes, which are removed from
        # the name) agree: this is one product carrying two regional barcodes.
        return "same_product_different_regional_barcode"

    fp_by_cause = Counter(fp_cause(row) for row in false_positives)
    fp_examples = {}
    for cause in sorted(fp_by_cause):
        fp_examples[cause] = [row for row in false_positives if fp_cause(row) == cause][:5]

    def fn_cause(match: dict, ours: dict, theirs: dict, row: dict) -> str:
        """Why did the name rule NOT say same, when the barcode says same?"""
        from product_intel.auto_rules import hard_conflict

        if hard_conflict(match, own_variant=ours, offer=theirs):
            return "blocked_by_a_hard_conflict_gate"
        if _barcodes(match)[2] != _barcodes(match)[3]:
            return "only_one_side_has_a_barcode"
        our_title = str(ours.get("title") or "")
        their_title = str(theirs.get("title") or "")
        if canonical_name(our_title) == canonical_name(their_title):
            return "size_or_unit_label"
        our_size_values = {(float(s.get("value") or 0), str(s.get("unit") or "")) for s in _sizes(ours)}
        their_size_values = {
            (float(s.get("value") or 0), str(s.get("unit") or "")) for s in _sizes(theirs)
        }
        if our_size_values and their_size_values and our_size_values != their_size_values:
            return "size_formatting_or_unit_label"
        our_tokens = set(tokenise(our_title))
        their_tokens = set(tokenise(their_title))
        if our_tokens and their_tokens and our_tokens != their_tokens:
            extras = (our_tokens ^ their_tokens)
            if extras & {"new", "improved", "original", "authentic", "genuine", "imported", "free", "gift", "offer"}:
                return "marketing_text_or_descriptor"
            if any(len(token) <= 3 for token in extras):
                return "abbreviation"
            return "wording_or_word_order"
        if row["score"] is not None and row["score"] < 0.86:
            return "score_below_threshold_other"
        return "blocked_by_a_gate"

    fn_by_cause = Counter(fn_cause(*data) for data in false_negative_data)
    fn_examples = {}
    for cause in sorted(fn_by_cause):
        fn_examples[cause] = [
            data[3] for data in false_negative_data if fn_cause(*data) == cause
        ][:5]

    # The owner's looser count: both barcodes valid and different, score >= 0.86.
    looser = sum(
        1
        for match, _ours, _theirs, barcode_same in both_barcode_pairs
        if not barcode_same and (_score(match) or 0) >= 0.86
    )

    # ------------------------------------------------------------------ 0b.4
    veto_rows = []
    for match, ours, theirs, barcode_same in both_barcode_pairs:
        if barcode_same:
            continue
        if canonical_name(ours.get("title") or "") != canonical_name(theirs.get("title") or ""):
            continue
        if size_agreement(ours, theirs) is not True:
            continue
        veto_rows.append(
            {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "brand": ours.get("brand_key") or "",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "ours_barcode": _barcodes(match)[0],
                "theirs_barcode": _barcodes(match)[1],
                "score": _score(match),
                "our_country_in_title": strip_edition(ours.get("title") or "")
                != (ours.get("title") or ""),
                "state": match.get("state"),
                "detail": match.get("decision_detail") or match.get("reason"),
            }
        )
    veto_by_brand = Counter(row["brand"] for row in veto_rows)
    veto_by_store = Counter(row["store"] for row in veto_rows)
    country_on_our_side = sum(1 for row in veto_rows if row["our_country_in_title"])

    # ------------------------------------------------------------------ 0b.5
    experiments.set_flags(bundle_set_rule=True)
    try:
        would_reject = []
        barcode_equal_bundle_looking = []
        for match in matches:
            ours, theirs = pair(match)
            if not ours or not theirs:
                continue
            if not bundle_conflict_for(ours, theirs):
                continue
            ours_barcode, theirs_barcode, ours_valid, theirs_valid = _barcodes(match)
            barcode_equal = ours_valid and theirs_valid and ours_barcode == theirs_barcode
            row = {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "state": match.get("state"),
                "confidence": match.get("confidence"),
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "barcode_equal": barcode_equal,
                "score": _score(match),
            }
            if barcode_equal:
                barcode_equal_bundle_looking.append(row)
            elif accepts_match(match):
                would_reject.append(row)
    finally:
        experiments.set_flags(bundle_set_rule=False)

    # ------------------------------------------------------------------ 0b.7
    own_price = {str(row.get("id")): float(row.get("effective_price_lkr") or 0) for row in variants.values()}
    extreme_gaps = []
    for match in matches:
        if not accepts_match(match):
            continue
        ours, theirs = pair(match)
        if not ours or not theirs or str(theirs.get("stock_state")) != "in_stock":
            continue
        barcode = (match.get("evidence") or {}).get("barcode") or {}
        if barcode.get("ours_valid") and barcode.get("theirs_valid"):
            continue
        our_value = own_price.get(str(ours.get("id"))) or 0
        their_value = float(theirs.get("effective_price_lkr") or 0)
        if not our_value or their_value <= 0:
            continue
        pct = (their_value - our_value) / our_value * 100
        if abs(pct) <= 40:
            continue
        extreme_gaps.append(
            {
                "pct": round(pct, 1),
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "ours_size": size_text(ours),
                "theirs_size": size_text(theirs),
                "ours_price": our_value,
                "theirs_price": their_value,
                "rule": match.get("system_rule") or match.get("reason"),
                "score": _score(match),
                "product_types_differ": product_type_sets_conflict(
                    ours.get("title") or "", theirs.get("title") or ""
                ),
            }
        )
    extreme_gaps.sort(key=lambda row: abs(row["pct"]), reverse=True)

    # ------------------------------------------------------------------ 0b.8
    blank_examples = defaultdict(list)
    blank_totals = Counter()
    blank_store_totals = Counter()
    for offer in offers.values():
        domain = domains.get(str(offer.get("store_id"))) or "?"
        blank_store_totals[domain] += 1
        if offer.get("size_value") not in (None, ""):
            continue
        blank_totals[domain] += 1
        if len(blank_examples[domain]) >= 10:
            continue
        blank_examples[domain].append(
            {
                "title": offer.get("title"),
                "variant_text": offer.get("variant_text"),
                "description": (offer.get("description") or "")[:180] or None,
                "size_text": offer.get("size_text"),
            }
        )

    # ------------------------------------------------------------------ 0b.9
    golden = _golden_v2(
        matches,
        variants,
        offers,
        domains,
    )
    with GOLDEN_V2.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(golden[0].keys()) if golden else ["store"])
        writer.writeheader()
        writer.writerows(golden)

    payload = {
        "0b0_unit_label": unit_summary,
        "0b0b_normalisation": {
            "before": before,
            "strict_before": strict,
            "after": after,
            "flips_to_same": flips_to_same[:40],
            "flips_to_same_count": len(flips_to_same),
            "flips_to_different": flips_to_different[:40],
            "flips_to_different_count": len(flips_to_different),
        },
        "0b0c_size_tolerance": tolerance,
        "0b1_false_positives": {
            "strict_precision_pct": strict["precision_pct"],
            "strict_false_positives": strict["false_positive"],
            "owner_definition_precision_pct": before["precision_pct"],
            "owner_definition_false_positives": before["false_positive"],
            "owner_looser_count_score_gte_086": looser,
            "counts_by_cause": dict(fp_by_cause),
            "examples": fp_examples,
        },
        "0b2_false_negatives": {
            "total": len(false_negative_rows),
            "counts_by_cause": dict(fn_by_cause),
            "examples": fn_examples,
        },
        "0b4_barcode_veto": {
            "pairs": len(veto_rows),
            "by_brand": dict(veto_by_brand.most_common(30)),
            "by_store": dict(veto_by_store),
            "pairs_with_country_on_our_side": country_on_our_side,
            "examples": veto_rows[:10],
            "option_a_match_count": len(veto_rows),
            "option_b_additional_matches": len(veto_rows),
        },
        "0b5_bundle_rule": {
            "accepted_matches_that_would_now_be_rejected": len(would_reject),
            "examples_rejected": would_reject[:20],
            "barcode_equal_bundle_looking_pairs": len(barcode_equal_bundle_looking),
            "barcode_equal_bundle_examples": barcode_equal_bundle_looking[:20],
        },
        "0b7_extreme_gaps": {
            "count": len(extreme_gaps),
            "rows": extreme_gaps[:60],
        },
        "0b8_unsized_examples": {
            domain: {
                "offers": blank_store_totals[domain],
                "blank": blank_totals[domain],
                "examples": blank_examples[domain],
            }
            for domain in sorted(blank_store_totals)
        },
        "0b9_golden_v2": {
            "rows": len(golden),
            "path": str(GOLDEN_V2),
        },
    }
    path = OUT / "step0b_analysis.json"
    path.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")

    print(
        json.dumps(
            {
                "unit_old_conflict": unit_summary["unit_type_conflict_rows_old_rule"],
                "unit_new_label_noise": unit_summary["new_label_noise"],
                "unit_new_reject": unit_summary["new_reject"],
                "barcode_equal_unit_mismatch": unit_summary["barcode_equal_pairs_with_unit_mismatch"],
                "precision_before": before["precision_pct"],
                "precision_after": after["precision_pct"],
                "recall_before": before["recall_pct"],
                "recall_after": after["recall_pct"],
                "flips_to_same": len(flips_to_same),
                "flips_to_different": len(flips_to_different),
                "veto_pairs": len(veto_rows),
                "bundle_would_reject": len(would_reject),
                "bundle_barcode_equal": len(barcode_equal_bundle_looking),
                "extreme_gaps": len(extreme_gaps),
                "golden_rows": len(golden),
                "written": str(path),
            },
            indent=2,
        )
    )
    return 0


def _golden_v2(matches, variants, offers, domains) -> list[dict]:
    """0b.9: the deduplicated labelling CSV, 20 unique rows per held outcome.

    Three of the four held outcomes are not persisted (the apply was held), so
    they are produced by running the rule pass in dry-run form over the pending
    and rejected rows. ``unit_label_noise`` comes from the 0b.0 analysis, and
    the last group is the pairs the new unit rule would still reject.
    """
    from product_intel.auto_rules import apply_rules, candidate_counts

    groups: dict[str, list[dict]] = defaultdict(list)
    seen: set[tuple[str, str, str]] = set()

    def add(match, ours, theirs, rule):
        store = domains.get(str(match.get("store_id"))) or "?"
        key = (store, str(ours.get("title")), str(theirs.get("title")))
        if key in seen:
            return
        seen.add(key)
        ours_barcode, theirs_barcode, _a, _b = _barcodes(match)
        our_price = float(ours.get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        gap = (
            round((their_price - our_price) / our_price * 100, 1)
            if our_price and their_price
            else None
        )
        groups[rule].append(
            {
                "store": store,
                "our_title": ours.get("title"),
                "our_size": size_text(ours),
                "our_price": our_price or None,
                "their_title": theirs.get("title"),
                "their_size": size_text(theirs),
                "their_price": their_price or None,
                "rule": rule,
                "score": _score(match),
                "correct?": "",
                "our_barcode": ours_barcode or None,
                "their_barcode": theirs_barcode or None,
                "our_url": ours.get("url"),
                "their_url": theirs.get("url"),
                "price_gap_pct": gap,
                "state_before": match.get("state"),
                "rule_before": match.get("system_rule") or match.get("reason"),
            }
        )

    counts = candidate_counts(matches, variants)
    for match in matches:
        if str(match.get("state")) not in ("pending", "rejected"):
            continue
        if match.get("reviewed_by"):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        outcome = apply_rules(
            match,
            own_variant=ours,
            offer=theirs,
            store_candidates=counts,
        )
        detail = outcome.detail or ""
        if detail not in (
            "unit_type_conflict",
            "edition_tie",
            "exact_name",
            "size_not_stated_name_match",
            "ambiguous_name",
            "size_unknown",
        ):
            continue
        add(match, ours, theirs, detail)

    # 0b.0: the label-noise examples and the pairs the new rule still rejects.
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        if not _unit_class_pair(ours, theirs):
            continue
        ours_barcode, theirs_barcode, ours_valid, theirs_valid = _barcodes(match)
        if ours_valid and theirs_valid and ours_barcode == theirs_barcode:
            continue
        outcome = _new_unit_outcome(ours, theirs, match)
        if outcome == "unit_label_noise":
            add(match, ours, theirs, "unit_label_noise")
        elif outcome == "reject":
            add(match, ours, theirs, "unit_class_still_rejects")

    rows: list[dict] = []
    for rule, items in groups.items():
        rows.extend(items[:20])
    rows.sort(key=lambda row: (row["rule"], row["store"]))
    return rows


if __name__ == "__main__":
    raise SystemExit(main())
