"""CHECKPOINT 11B Step 0 dry run + golden set (READ ONLY).

Reports what each new rule WOULD decide, per store, with examples, and writes the
200-pair labelling CSV. It never writes the database: the owner reviews the
edition-tie and size-rule outcomes before anything is applied (0.5b, 0.6a.4).

    python scripts/product_intel_step0_dry_run.py
"""

from __future__ import annotations

import csv
import io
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
    apply_rules,
    candidate_counts,
)
from product_intel.matching import (  # noqa: E402
    size_text,
)

OUT = Path("E:/kilo-tmp/checkpoint11b")
GOLDEN = OUT / "golden_set_200.csv"


def _score(match: dict) -> float | None:
    value = ((match.get("evidence") or {}).get("name") or {}).get("score")
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _spread(rows: list[dict], want: int) -> list[dict]:
    by_store: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        by_store[row["store"]].append(row)
    picked: list[dict] = []
    queues = [list(items) for _store, items in sorted(by_store.items())]
    while len(picked) < want and any(queues):
        for queue in queues:
            if queue and len(picked) < want:
                picked.append(queue.pop(0))
    return picked


def main() -> int:
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    domains = {sid: row.get("domain") for sid, row in stores.items()}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    undone = {
        str(row.get("match_id"))
        for row in repo.select_all(repo.REVIEW_DECISIONS)
        if row.get("undone_at") and str(row.get("reviewer_kind") or "") == "human"
    }

    counts = candidate_counts(matches, variants)
    outcomes: list[dict] = []
    for match in matches:
        if str(match.get("state")) not in ("pending", "rejected"):
            continue
        if match.get("reviewed_by") or str(match.get("id")) in undone:
            continue
        own_variant = variants.get(str(match.get("own_variant_id"))) or {}
        offer = offers.get(str(match.get("offer_id"))) or {}
        outcome = apply_rules(
            match,
            own_variant=own_variant,
            offer=offer,
            store_candidates=counts,
        )
        if outcome.action == "none":
            continue
        outcomes.append(
            {
                "match": match,
                "outcome": outcome,
                "own": own_variant,
                "offer": offer,
                "store": domains.get(str(match.get("store_id"))) or "?",
            }
        )

    by_detail: dict[str, list[dict]] = defaultdict(list)
    by_detail_store: dict[str, Counter] = defaultdict(Counter)
    for row in outcomes:
        detail = row["outcome"].detail or row["outcome"].reason or "?"
        by_detail[detail].append(row)
        by_detail_store[detail][row["store"]] += 1

    def example(row: dict) -> dict:
        match = row["match"]
        return {
            "store": row["store"],
            "decided": row["outcome"].detail or row["outcome"].reason,
            "action": row["outcome"].action,
            "score": _score(match),
            "ours": row["own"].get("title"),
            "ours_size": size_text(row["own"]) if row["own"] else "",
            "theirs": row["offer"].get("title"),
            "theirs_size": size_text(row["offer"]) if row["offer"] else "",
            "old_state": match.get("state"),
            "old_detail": match.get("decision_detail") or match.get("reason"),
        }

    report = {
        "rows_scanned": len(matches),
        "would_change": len(outcomes),
        "by_detail": {detail: len(rows) for detail, rows in by_detail.items()},
        "by_detail_store": {detail: dict(counter) for detail, counter in by_detail_store.items()},
        "edition_tie": [example(row) for row in _spread(by_detail.get("edition_tie", []), 20)],
        "unit_type_conflict": [
            example(row) for row in _spread(by_detail.get("unit_type_conflict", []), 20)
        ],
        "size_not_stated_name_match": [
            example(row) for row in _spread(by_detail.get("size_not_stated_name_match", []), 20)
        ],
        "exact_name": [example(row) for row in _spread(by_detail.get("exact_name", []), 20)],
        "hibeauty_rule2_candidates": [
            example(row)
            for row in by_detail.get("size_not_stated_name_match", [])
            if row["store"] == "hibeauty.lk"
        ],
    }

    # --- 0.9 golden set ------------------------------------------------------
    OUT.mkdir(parents=True, exist_ok=True)

    accepted_pool = [
        row
        for row in outcomes
        if row["outcome"].action == "accept"
        and (row["outcome"].detail or "") in (
            "edition_tie",
            "size_not_stated_name_match",
            "exact_name",
            "confirmed_by_rule",
            "barcode_match",
        )
    ]
    rejected_pool = [
        row
        for row in outcomes
        if row["outcome"].action == "reject"
    ]
    rejected_pool.sort(key=lambda row: (_score(row["match"]) or 0), reverse=True)

    accepted = _spread(accepted_pool, 100) or accepted_pool[:100]
    rejected = _spread(rejected_pool[:400], 100) or rejected_pool[:100]

    # The new rules reject only 47 pairs, but the owner asked for 100 rejected
    # rows to label. Fill the remainder from the highest-scoring REJECTED rows
    # that the rules leave alone, so the sample covers the existing decisions a
    # reviewer most needs to check.
    if len(rejected) < 100:
        already = {str(row["match"].get("id")) for row in rejected}
        leftover = [
            row
            for row in outcomes
            if row["outcome"].action == "reject"
            and str(row["match"].get("id")) not in already
        ]
        if not leftover:
            leftover = [
                {
                    "match": match,
                    "own": variants.get(str(match.get("own_variant_id"))) or {},
                    "offer": offers.get(str(match.get("offer_id"))) or {},
                    "store": domains.get(str(match.get("store_id"))) or "?",
                    "outcome": type(
                        "Leftover",
                        (),
                        {
                            "detail": match.get("decision_detail") or match.get("reason"),
                            "reason": match.get("reason"),
                            "action": "reject",
                        },
                    )(),
                }
                for match in matches
                if str(match.get("state")) == "rejected"
                and str(match.get("id")) not in already
            ]
            leftover.sort(key=lambda row: (_score(row["match"]) or 0), reverse=True)
        rejected.extend(_spread(leftover[:400], 100 - len(rejected)) or leftover[: 100 - len(rejected)])

    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(
        [
            "store",
            "our_title",
            "our_size",
            "our_price",
            "their_title",
            "their_size",
            "their_price",
            "rule",
            "score",
            "correct?",
        ]
    )
    for row in accepted + rejected:
        match = row["match"]
        own = row["own"]
        offer = row["offer"]
        writer.writerow(
            [
                row["store"],
                own.get("title") or "",
                size_text(own) if own else "",
                own.get("effective_price_lkr") or "",
                offer.get("title") or "",
                size_text(offer) if offer else "",
                offer.get("effective_price_lkr") or "",
                row["outcome"].detail or row["outcome"].reason or "",
                _score(match) if _score(match) is not None else "",
                "",
            ]
        )
    GOLDEN.write_bytes(b"\xef\xbb\xbf" + buffer.getvalue().encode("utf-8"))

    report["golden_set"] = {
        "path": str(GOLDEN),
        "accepted_rows": len(accepted),
        "rejected_rows": len(rejected),
        "total": len(accepted) + len(rejected),
    }

    path = OUT / "step0_dry_run.json"
    path.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k not in (
        "edition_tie", "unit_type_conflict", "size_not_stated_name_match",
        "exact_name", "hibeauty_rule2_candidates",
    )}, indent=2, default=str))
    print(f"dry run: nothing written except {GOLDEN}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
