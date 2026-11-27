"""0d.4: the audit file the owner spot-checks.

Writes every row the owner asked for, grouped by rule, with an empty
``correct?`` column and a ``rollback_id`` that matches an entry in
rollback.jsonl.

Groups:
  * EVERY pair with a one-sided number or variant word
  * EVERY pair where the 2% size tolerance was used
  * EVERY unsized match with a gap above 40% either way
  * 20 random descriptor-only edition matches
  * 20 random edition_tie
  * 10 random exact_name

    python scripts/product_intel_step0d_audit.py
"""

from __future__ import annotations

import csv
import json
import random
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import descriptor_evidence  # noqa: E402
from product_intel.matching import accepts_match, size_text  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b4")
ROLLBACK = OUT / "rollback.jsonl"
RANDOM_SEED = 20261127  # fixed so the sample is reproducible


def _rollback_ids() -> set[str]:
    ids = set()
    if not ROLLBACK.exists():
        return ids
    with ROLLBACK.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                ids.add(str(json.loads(line).get("match_id")))
            except json.JSONDecodeError:
                continue
    return ids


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
    rollback_ids = _rollback_ids()

    rows_by_group: dict[str, list[dict]] = defaultdict(list)
    # Every eligible accepted row, kept separately so the random samples draw
    # from the whole rule population rather than only rows that already landed
    # in a group.
    all_rows: dict[str, list[dict]] = defaultdict(list)
    for match in matches:
        if not accepts_match(match):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        detail = str(match.get("decision_detail") or "")
        if detail not in (
            "edition_match_different_barcode",
            "descriptor_match",
            "edition_tie",
            "exact_name",
            "size_not_stated_name_match",
        ):
            continue
        evidence = descriptor_evidence(ours, theirs)
        our_price = float(ours.get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        gap = round((their_price - our_price) / our_price * 100, 1) if our_price and their_price else None
        barcode = (match.get("evidence") or {}).get("barcode") or {}
        row = {
            "match_id": str(match.get("id")),
            "rollback_id": str(match.get("id")) if str(match.get("id")) in rollback_ids else "",
            "store": domains.get(str(match.get("store_id"))) or "?",
            "our_title": ours.get("title"),
            "their_title": theirs.get("title"),
            "our_size": size_text(ours),
            "their_size": size_text(theirs),
            "our_barcode": barcode.get("ours") or "",
            "their_barcode": barcode.get("theirs") or "",
            "our_price": our_price or None,
            "their_price": their_price or None,
            "gap_pct": gap,
            "rule": detail,
            "size_tolerance_pct": evidence.get("size_tolerance_pct"),
            "one_sided_numbers_ours": " ".join(evidence.get("one_sided_numbers", {}).get("ours") or []),
            "one_sided_numbers_theirs": " ".join(evidence.get("one_sided_numbers", {}).get("theirs") or []),
            "one_sided_variants": "; ".join(
                f"{family}:{data.get('side')}:{','.join(data.get('values') or [])}"
                for family, data in (evidence.get("one_sided_variants") or {}).items()
            ),
            "our_url": ours.get("source_url") or ours.get("url") or "",
            "their_url": theirs.get("source_url") or theirs.get("url") or "",
            "correct?": "",
        }

        has_one_sided = bool(
            row["one_sided_numbers_ours"]
            or row["one_sided_numbers_theirs"]
            or row["one_sided_variants"]
        )
        all_rows[detail].append(row)
        if has_one_sided:
            rows_by_group["one_sided_number_or_variant"].append(row)
        if row["size_tolerance_pct"]:
            rows_by_group["size_tolerance_used"].append(row)
        if detail == "size_not_stated_name_match" and gap is not None and abs(gap) > 40:
            rows_by_group["unsized_gap_over_40pct"].append(row)

    rng = random.Random(RANDOM_SEED)

    def sample(detail: str, count: int) -> list[dict]:
        unique = {row["match_id"]: row for row in all_rows.get(detail, [])}
        unique = sorted(unique.values(), key=lambda row: row["match_id"])
        return rng.sample(unique, min(count, len(unique)))

    rows_by_group["random_descriptor_only_edition"] = sample(
        "edition_match_different_barcode", 20
    )
    rows_by_group["random_edition_tie"] = sample("edition_tie", 20)
    rows_by_group["random_exact_name"] = sample("exact_name", 10)

    fields = [
        "group",
        "match_id",
        "rollback_id",
        "store",
        "our_title",
        "their_title",
        "our_size",
        "their_size",
        "our_barcode",
        "their_barcode",
        "our_price",
        "their_price",
        "gap_pct",
        "rule",
        "size_tolerance_pct",
        "one_sided_numbers_ours",
        "one_sided_numbers_theirs",
        "one_sided_variants",
        "our_url",
        "their_url",
        "correct?",
    ]
    path = OUT / "audit_for_owner.csv"
    counts: Counter = Counter()
    seen: set[tuple[str, str]] = set()
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for group in sorted(rows_by_group):
            for row in rows_by_group[group]:
                key = (group, row["match_id"])
                if key in seen:
                    continue
                seen.add(key)
                writer.writerow({"group": group, **row})
                counts[group] += 1

    summary = {
        "path": str(path),
        "rows": sum(counts.values()),
        "by_group": dict(counts),
        "rollback_ids_available": len(rollback_ids),
    }
    (OUT / "audit_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
