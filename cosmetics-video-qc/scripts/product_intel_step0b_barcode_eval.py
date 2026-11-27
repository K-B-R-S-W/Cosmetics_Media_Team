"""0b.3: the permanent both-barcode evaluation harness (READ ONLY).

Scores the name rule against the barcodes and prints precision and recall, per
store and overall, with the fixed 60-pair regression fixture. This is the same
measurement the pytest gate uses, available as a script so a future rule change
can be checked in one command.

    python scripts/product_intel_step0b_barcode_eval.py            # live data
    python scripts/product_intel_step0b_barcode_eval.py --fixture   # 60 fixed pairs
"""

from __future__ import annotations

import json
import sys
from argparse import ArgumentParser
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel.matching import bundle_conflict_for, exact_name_match, size_agreement  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b2")


def _fixture_pairs():
    """The 60 fixed labelled pairs, imported from the pytest fixture."""
    sys.path.insert(0, str(BACKEND / "tests"))
    from test_product_intel_step0b import FALSE_PAIRS, TRUE_PAIRS

    return [(pair, True) for pair in TRUE_PAIRS] + [(pair, False) for pair in FALSE_PAIRS]


def _row(prefix, title, size):
    return {
        "id": f"{prefix}-1",
        "title": title,
        "brand_key": "",
        "brand_raw": "",
        "size_value": size,
        "size_unit": "ml",
        "size_text": f"{size}ml",
    }


def _says_same(ours, theirs, normalisation: str) -> bool:
    previous = experiments.TITLE_NORMALISATION
    experiments.set_flags(title_normalisation=normalisation)
    try:
        return bool(
            exact_name_match(ours, theirs)
            and size_agreement(ours, theirs) is not False
            and not bundle_conflict_for(ours, theirs)
        )
    finally:
        experiments.set_flags(title_normalisation=previous)


def fixture_report(normalisation: str = "v2") -> dict:
    totals = Counter()
    misses = []
    for (our_title, their_title, our_size, their_size), expected in _fixture_pairs():
        ours = _row("own", our_title, our_size)
        theirs = _row("offer", their_title, their_size)
        says = _says_same(ours, theirs, normalisation)
        if says == expected:
            totals["correct"] += 1
        else:
            totals["wrong"] += 1
            misses.append({"ours": our_title, "theirs": their_title, "expected": expected, "got": says})
    return {
        "pairs": sum(totals.values()),
        "correct": totals["correct"],
        "wrong": totals["wrong"],
        "accuracy_pct": round(100 * totals["correct"] / max(1, sum(totals.values())), 1),
        "misses": misses,
    }


def live_report(normalisation: str = "v1") -> dict:
    from product_intel import repository as repo

    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    domains = {sid: row.get("domain") for sid, row in stores.items()}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    per_store: dict[str, Counter] = {}
    totals = Counter()
    for match in matches:
        barcode = (match.get("evidence") or {}).get("barcode") or {}
        if not (barcode.get("ours_valid") and barcode.get("theirs_valid")):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        barcode_same = str(barcode.get("ours")) == str(barcode.get("theirs"))
        says_same = _says_same(ours, theirs, normalisation)
        domain = domains.get(str(match.get("store_id"))) or "?"
        bucket = per_store.setdefault(domain, Counter())
        if says_same and barcode_same:
            verdict = "true_positive"
        elif says_same and not barcode_same:
            verdict = "false_positive"
        elif not says_same and barcode_same:
            verdict = "false_negative"
        else:
            verdict = "true_negative"
        bucket[verdict] += 1
        totals[verdict] += 1

    def summary(counts: Counter) -> dict:
        return {
            **counts,
            "precision_pct": round(
                100 * counts["true_positive"] / max(1, counts["true_positive"] + counts["false_positive"]),
                1,
            ),
            "recall_pct": round(
                100 * counts["true_positive"] / max(1, counts["true_positive"] + counts["false_negative"]),
                1,
            ),
        }

    return {
        "normalisation": normalisation,
        "overall": summary(totals),
        "per_store": {domain: summary(counts) for domain, counts in sorted(per_store.items())},
    }


def main() -> int:
    parser = ArgumentParser()
    parser.add_argument("--fixture", action="store_true", help="score the 60 fixed pairs only")
    parser.add_argument("--normalisation", choices=("v1", "v2"), default=None)
    args = parser.parse_args()

    if args.fixture:
        payload = {
            "fixture_v2": fixture_report("v2"),
            "fixture_v1": fixture_report("v1"),
        }
    else:
        normalisation = args.normalisation or "v1"
        payload = {"live": live_report(normalisation), "fixture_v2": fixture_report("v2")}

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "barcode_eval.json"
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(json.dumps(payload, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
