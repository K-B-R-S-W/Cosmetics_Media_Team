"""0e.2b impact: which existing accepted matches would the line-word guard block?

READ ONLY, runs nothing that changes data. The owner said the guard applies only
to NEW decisions, and every accepted match it would have blocked must go to the
Review Queue with reason ``review_variant_line_word``. This script produces that
list and the counts, so the operator can see the blast radius before any change.

    python scripts/product_intel_step0e_impact.py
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
    duration_conflict,
    one_sided_duration,
    size_text,
    variant_line_conflict,
)

OUT = Path("E:/kilo-tmp/checkpoint11c")


def _barcode_equal(match: dict) -> bool:
    b = (match.get("evidence") or {}).get("barcode") or {}
    return (
        bool(b.get("ours_valid"))
        and bool(b.get("theirs_valid"))
        and str(b.get("ours") or "")
        and str(b.get("ours")) == str(b.get("theirs"))
    )


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)

    rows = []
    for match in matches:
        if not accepts_match(match):
            continue
        if str(match.get("reviewed_by") or ""):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        equal_barcode = _barcode_equal(match)
        line_words = variant_line_conflict(ours, theirs)
        durations = duration_conflict(ours, theirs)
        if not line_words and not durations:
            continue
        # 0e.2b: the guard skips equal-barcode pairs entirely.
        if equal_barcode and not durations:
            continue
        rows.append(
            {
                "match_id": str(match.get("id")),
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "rule": match.get("decision_detail") or match.get("system_rule"),
                "equal_barcode": equal_barcode,
                "line_words_one_sided": " ".join(sorted(line_words)),
                "duration_conflict": durations,
                "duration_one_sided": one_sided_duration(ours, theirs),
                "our_price": float(ours.get("effective_price_lkr") or 0) or None,
                "their_price": float(theirs.get("effective_price_lkr") or 0) or None,
            }
        )

    by_reason: Counter = Counter()
    for row in rows:
        if row["duration_conflict"]:
            by_reason["duration_conflict"] += 1
        elif row["line_words_one_sided"]:
            by_reason["variant_line_word"] += 1
    by_store: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        reason = "duration_conflict" if row["duration_conflict"] else "variant_line_word"
        by_store[row["store"]][reason] += 1

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "guard_impact.csv"
    fields = [
        "match_id",
        "store",
        "our_title",
        "their_title",
        "our_size",
        "their_size",
        "rule",
        "equal_barcode",
        "line_words_one_sided",
        "duration_conflict",
        "duration_one_sided",
        "our_price",
        "their_price",
        "reason_used",
    ]
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in sorted(rows, key=lambda r: (r["store"], str(r["ours"]))):
            writer.writerow(
                {
                    "match_id": row["match_id"],
                    "store": row["store"],
                    "our_title": row["ours"],
                    "their_title": row["theirs"],
                    "our_size": row["our_size"],
                    "their_size": row["their_size"],
                    "rule": row["rule"],
                    "equal_barcode": row["equal_barcode"],
                    "line_words_one_sided": row["line_words_one_sided"],
                    "duration_conflict": row["duration_conflict"],
                    "duration_one_sided": row["duration_one_sided"],
                    "our_price": row["our_price"],
                    "their_price": row["their_price"],
                    "reason_used": "duration_conflict"
                    if row["duration_conflict"]
                    else "variant_line_word",
                }
            )

    payload = {
        "accepted_matches_examined": sum(1 for m in matches if accepts_match(m)),
        "would_be_blocked": len(rows),
        "by_reason": dict(by_reason),
        "by_store": {store: dict(counts) for store, counts in sorted(by_store.items())},
        "csv": str(path),
        "rows": rows,
    }
    (OUT / "guard_impact.json").write_text(
        json.dumps(payload, indent=2, default=str, ensure_ascii=False), encoding="utf-8"
    )
    print(
        json.dumps(
            {k: v for k, v in payload.items() if k != "rows"},
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
