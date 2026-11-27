"""CHECKPOINT 10 A: why a >= 0.86 candidate was not confirmed by a rule.

Read-only. Loads the matches, own variants and offers, re-runs the rules in
memory (``apply_rules`` is pure), and reports the blocking cause for every
pending row whose stored name score is at or above the rule threshold.

Nothing is written: no rule change, no row change, no epoch bump.

Usage:
    python scripts/product_intel_why_pending.py            # table by cause/store
    python scripts/product_intel_why_pending.py --examples 15
    python scripts/product_intel_why_pending.py --json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import (  # noqa: E402
    _score,
    candidate_counts,
    is_human_decided,
    was_undone,
)
from product_intel.auto_rules import _rule3_block as rule_block  # noqa: E402
from product_intel.matching import (  # noqa: E402
    RULE_SCORE,
    size_agreement,
)

# Coarse buckets, matching the categories requested at CHECKPOINT 10.
COARSE = {
    "size_not_exact": "Size state not exact",
    "ambiguous_offer": "Per-store uniqueness: more than one own candidate for the offer",
    "ambiguous_variant": "Per-store uniqueness: more than one candidate for our variant",
    "ambiguous_both": "Per-store uniqueness: both sides ambiguous",
    "edition_unverified": "Edition",
    "edition_mismatch": "Edition",
    "edition_not_stated": "Edition",
    "variant_conflict": "Form / variant / bundle conflict",
    "number_conflict": "Form / variant / bundle conflict",
    "bundle_conflict": "Form / variant / bundle conflict",
    "form_conflict": "Form / variant / bundle conflict",
    "brand_mismatch": "Other",
    "both_valid_gtin": "Valid GTIN present on both sides",
    "reason_not_eligible": "Reason not eligible",
    "human_decided": "Reason not eligible",
    "undone": "Reason not eligible",
    "number_state_none": "Numbers: both sides have none, wrongly treated as a conflict",
    "below_threshold": "Name score below 0.86",
    "other": "Other",
}


def _load():
    matches = repo.select_all(repo.MATCHES)
    own = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    stores = {str(row.get("id")): row.get("domain") for row in repo.list_stores(enabled_only=False)}
    return matches, own, offers, stores


def _size_text(row: dict) -> str:
    text = row.get("size_text")
    if text:
        return str(text)
    value = row.get("size_value")
    unit = row.get("size_unit")
    if value is None:
        return ""
    return f"{value}{unit or ''}"


def _sizes_text(row: dict) -> str:
    sizes = row.get("sizes")
    if isinstance(sizes, list) and sizes:
        parts = []
        for size in sizes:
            if isinstance(size, dict):
                parts.append(str(size.get("text") or f"{size.get('value')}{size.get('unit') or ''}"))
            else:
                parts.append(str(size))
        return " + ".join(part for part in parts if part)
    return _size_text(row)


def classify(match, own, offers, counts) -> tuple[str, str]:
    """Return (fine cause, human explanation) for one pending >= 0.86 row."""
    if is_human_decided(match):
        return "human_decided", "a person already decided this pair"
    if was_undone(match):
        return "undone", "a person undid the rule decision for this pair"

    own_variant = own.get(str(match.get("own_variant_id") or "")) or {}
    offer = offers.get(str(match.get("offer_id") or "")) or {}
    evidence = match.get("evidence") or {}
    barcode = evidence.get("barcode") or {}
    ours_valid = bool(barcode.get("ours_valid"))
    theirs_valid = bool(barcode.get("theirs_valid"))

    # Below the threshold the score itself is the governing condition: any
    # conflict the rule would find is moot until the score reaches 0.86.
    score = _score(match)
    if score is not None and score < RULE_SCORE:
        return (
            "below_threshold",
            f"name score {score:.4f} is below the {RULE_SCORE} rule threshold",
        )

    # Rule 3 cannot act when both sides publish a valid GTIN, by definition.
    if ours_valid and theirs_valid:
        # Say why the pair is still open: size or edition.
        size_state = size_agreement(own_variant, offer)
        edition = str((evidence.get("edition") or {}).get("relation") or "")
        if size_state is not True:
            return "both_valid_gtin", "both sides have a valid GTIN, so only a barcode rule can decide; size is not an exact agreement"
        if edition in ("", "mismatch", "unverified"):
            return "both_valid_gtin", "both sides have a valid GTIN, so only a barcode rule can decide; edition is not settled"
        return "both_valid_gtin", "both sides have a valid GTIN and the pair is still open"

    # Usual rule 3 path: report the first block the rule raises.
    block = _rule3_block(match, own_variant, offer)
    if block:
        return block, _explain(block, match, own_variant, offer)

    # The rule found no conflict, so the remaining block is uniqueness.
    offer_counts = counts["offer_candidates"]
    variant_counts = counts["variant_candidates"]
    offer_id = str(match.get("offer_id") or "")
    variant_key = f"{match.get('store_id')}:{match.get('own_variant_id')}"
    offer_hits = offer_counts.get(offer_id, 0)
    variant_hits = variant_counts.get(variant_key, 0)
    if offer_hits != 1 and variant_hits != 1:
        return "ambiguous_both", f"{offer_hits} own candidates for this offer and {variant_hits} candidates for our variant in this store"
    if offer_hits != 1:
        return "ambiguous_offer", f"{offer_hits} own candidates for this offer at >= {RULE_SCORE}"
    if variant_hits != 1:
        return "ambiguous_variant", f"{variant_hits} candidates for our variant in this store at >= {RULE_SCORE}"

    # No block and unique: the rule would accept it now. Stored rows predate the
    # rule or its evidence changed, but nothing was re-decided in this analysis.
    return "other", "no blocking condition found; the rule would accept this row on a fresh pass"


def _rule3_block(match, own_variant, offer) -> str | None:
    """The rule's blocking cause, with the numbers quirk named precisely.

    ``_evidence`` stores ``numbers`` as one of ``none``, ``equal``, ``differ`` or
    ``one_sided``. ``_rule3_block`` accepts only ``""`` or ``"equal"``, so
    ``"none"`` (neither side publishes a number) is reported as a conflict. That
    is a bug in the rule, not a real conflict, and it is called out separately so
    the counts are not misread. No rule is changed here.
    """
    block = rule_block(match, own_variant=own_variant, offer=offer)
    if block == "number_conflict":
        numbers = str((match.get("evidence") or {}).get("numbers") or "")
        if numbers in ("none", ""):
            return "number_state_none"
    return block


def _explain(block: str, match, own_variant, offer) -> str:
    evidence = match.get("evidence") or {}
    ours = (evidence.get("name") or {}).get("ours") or ""
    theirs = (evidence.get("name") or {}).get("theirs") or ""
    if block == "size_not_exact":
        return f"our size {_sizes_text(own_variant) or 'unparsed'} vs their size {_sizes_text(offer) or 'unparsed'}"
    if block == "variant_conflict":
        return f"variant {evidence.get('variant', {}).get('ours')} vs {evidence.get('variant', {}).get('theirs')}"
    if block == "number_conflict":
        return f"numbers differ: {ours} vs {theirs}"
    if block == "number_state_none":
        return "neither side publishes a number; the rule reads 'none' as a conflict"
    if block == "form_conflict":
        return f"product form differs: {ours} vs {theirs}"
    if block == "bundle_conflict":
        return "one side is a bundle"
    if block == "brand_mismatch":
        return f"brand key {evidence.get('brand', {}).get('ours')} vs {evidence.get('brand', {}).get('theirs')}"
    if block.startswith("edition"):
        return f"edition relation {block.removeprefix('edition_')}"
    return ""


def analyse() -> dict:
    matches, own, offers, stores = _load()
    counts = candidate_counts(matches)

    rows = []
    for match in matches:
        if str(match.get("state")) != "pending":
            continue
        score = _score(match)
        if score is None or score < RULE_SCORE:
            continue
        cause, detail = classify(match, own, offers, counts)
        own_variant = own.get(str(match.get("own_variant_id") or "")) or {}
        offer = offers.get(str(match.get("offer_id") or "")) or {}
        rows.append(
            {
                "match_id": str(match.get("id") or ""),
                "store": stores.get(str(match.get("store_id")), ""),
                "reason": str(match.get("reason") or ""),
                "confidence": str(match.get("confidence") or ""),
                "score": score,
                "cause": cause,
                "cause_label": COARSE.get(cause, "Other"),
                "detail": detail,
                "our_title": (match.get("evidence") or {}).get("name", {}).get("ours") or "",
                "their_title": (match.get("evidence") or {}).get("name", {}).get("theirs") or "",
                "our_size": _sizes_text(own_variant),
                "their_size": _sizes_text(offer),
                "our_barcode": (match.get("evidence") or {}).get("barcode", {}).get("ours") or "",
                "their_barcode": (match.get("evidence") or {}).get("barcode", {}).get("theirs") or "",
            }
        )
    return {"rows": rows, "total": len(rows)}


def report(payload: dict) -> None:
    rows = payload["rows"]
    by_cause = Counter(row["cause"] for row in rows)
    by_coarse = Counter(row["cause_label"] for row in rows)
    by_store_cause: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        by_store_cause[row["store"]][row["cause_label"]] += 1
    by_reason = Counter(row["reason"] for row in rows)
    by_reason_cause: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        by_reason_cause[row["reason"]][row["cause_label"]] += 1

    print(f"pending rows with name score >= {RULE_SCORE}: {payload['total']}")
    print()
    print("By coarse cause")
    for label, count in by_coarse.most_common():
        print(f"  {count:5d}  {label}")
    print()
    print("By fine cause")
    for cause, count in by_cause.most_common():
        print(f"  {count:5d}  {cause}")
    print()
    print("By stored reason x coarse cause")
    labels = [label for label, _ in by_coarse.most_common()]
    print("  " + "reason".ljust(22) + "total".rjust(7) + "".join(label[:26].rjust(28) for label in labels))
    for reason, counts in sorted(by_reason_cause.items(), key=lambda item: -sum(item[1].values())):
        cells = "".join(str(counts.get(label, 0)).rjust(28) for label in labels)
        print("  " + reason.ljust(22) + str(sum(counts.values())).rjust(7) + cells)
    print()
    print("By store x coarse cause")
    print("  " + "store".ljust(22) + "total".rjust(7) + "".join(label[:26].rjust(28) for label in labels))
    for store, counts in sorted(by_store_cause.items(), key=lambda item: -sum(item[1].values())):
        cells = "".join(str(counts.get(label, 0)).rjust(28) for label in labels)
        print("  " + (store or "?").ljust(22) + str(sum(counts.values())).rjust(7) + cells)
    print()
    print("Stored reasons in this set:", dict(by_reason.most_common()))


def examples(payload: dict, limit: int) -> None:
    rows = [row for row in payload["rows"] if row["reason"] == "strong_name"]
    rows.sort(key=lambda row: (-row["score"], row["store"]))
    # Spread the sample across stores so one store cannot fill every slot.
    picked: list[dict] = []
    used_stores: Counter = Counter()
    for row in rows:
        if used_stores[row["store"]] >= 2:
            continue
        picked.append(row)
        used_stores[row["store"]] += 1
        if len(picked) >= limit:
            break
    for row in rows:
        if len(picked) >= limit:
            break
        if row not in picked:
            picked.append(row)

    print(f"strong_name rows >= {RULE_SCORE} not confirmed: {len(rows)}; showing {min(limit, len(picked))}")
    print()
    for row in picked:
        print(f"- {row['store']}  score {row['score']}  cause {row['cause']}")
        print(f"    ours:   {row['our_title']}  [{row['our_size'] or 'size unparsed'}]  gtin {row['our_barcode'] or '-'}")
        print(f"    theirs: {row['their_title']}  [{row['their_size'] or 'size unparsed'}]  gtin {row['their_barcode'] or '-'}")
        print(f"    why:    {row['detail']}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Why a >= 0.86 candidate was not confirmed.")
    parser.add_argument("--examples", type=int, default=0, help="print N strong_name examples")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args()

    payload = analyse()
    if args.json:
        print(json.dumps(payload, indent=2, default=str))
    else:
        report(payload)
        if args.examples:
            print()
            examples(payload, args.examples)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
