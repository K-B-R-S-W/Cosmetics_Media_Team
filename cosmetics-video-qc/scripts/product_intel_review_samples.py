"""CHECKPOINT 10 B: random review samples, one CSV for Excel.

Read-only. Writes exactly one file outside git and never touches the database:
no update, no insert, no delete, no epoch bump.

30 random rows (fixed seed) from each bucket:
  size_ambiguous 0.40-0.55, size_ambiguous >= 0.86, strong_name >= 0.86,
  strong_name 0.75-0.86, medium_name 0.55-0.75, weak_name 0.40-0.55

Columns: bucket, store, our title, their title, our size, their size,
our barcode, their barcode, name score, reason, blocking cause.

Usage:
    python scripts/product_intel_review_samples.py
    python scripts/product_intel_review_samples.py --out E:/kilo-tmp/samples.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel.auto_rules import _score, candidate_counts  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from product_intel_why_pending import COARSE, _sizes_text, classify  # noqa: E402

SEED = 20261127
PER_BUCKET = 30

BUCKETS = [
    ("size_ambiguous", 0.40, 0.55, "size_ambiguous 0.40-0.55"),
    ("size_ambiguous", 0.86, 1.01, "size_ambiguous >= 0.86"),
    ("strong_name", 0.86, 1.01, "strong_name >= 0.86"),
    ("strong_name", 0.75, 0.86, "strong_name 0.75-0.86"),
    ("medium_name", 0.55, 0.75, "medium_name 0.55-0.75"),
    ("weak_name", 0.40, 0.55, "weak_name 0.40-0.55"),
]

COLUMNS = [
    "bucket",
    "store",
    "our title",
    "their title",
    "our size",
    "their size",
    "our barcode",
    "their barcode",
    "name score",
    "reason",
    "blocking cause",
]


def _in_range(score: float, low: float, high: float) -> bool:
    return low <= score < high


def build_rows(matches, own, offers, stores):
    counts = candidate_counts(matches)
    pools: dict[str, list[dict]] = {label: [] for _, _, _, label in BUCKETS}
    for match in matches:
        if str(match.get("state")) != "pending":
            continue
        score = _score(match)
        if score is None:
            continue
        reason = str(match.get("reason") or "")
        for bucket_reason, low, high, label in BUCKETS:
            if reason != bucket_reason or not _in_range(score, low, high):
                continue
            own_variant = own.get(str(match.get("own_variant_id") or "")) or {}
            offer = offers.get(str(match.get("offer_id") or "")) or {}
            cause, _detail = classify(match, own, offers, counts)
            evidence = match.get("evidence") or {}
            pools[label].append(
                {
                    "bucket": label,
                    "store": stores.get(str(match.get("store_id")), ""),
                    "our title": (evidence.get("name") or {}).get("ours") or "",
                    "their title": (evidence.get("name") or {}).get("theirs") or "",
                    "our size": _sizes_text(own_variant),
                    "their size": _sizes_text(offer),
                    "our barcode": (evidence.get("barcode") or {}).get("ours") or "",
                    "their barcode": (evidence.get("barcode") or {}).get("theirs") or "",
                    "name score": f"{score:.4f}",
                    "reason": reason,
                    "blocking cause": COARSE.get(cause, cause),
                }
            )
    return pools


def main() -> int:
    parser = argparse.ArgumentParser(description="Export review samples to CSV.")
    parser.add_argument(
        "--out",
        default=str(Path(r"E:\kilo-tmp") / "product_intel_review_samples.csv"),
        help="output CSV path",
    )
    args = parser.parse_args()

    from product_intel import repository as repo

    matches = repo.select_all(repo.MATCHES)
    own = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    stores = {
        str(row.get("id")): row.get("domain")
        for row in repo.list_stores(enabled_only=False)
    }

    pools = build_rows(matches, own, offers, stores)
    rng = random.Random(SEED)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    summary = {}
    with out.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS)
        writer.writeheader()
        for _bucket_reason, _low, _high, label in BUCKETS:
            pool = sorted(
                pools[label],
                key=lambda row: (
                    row["store"],
                    row["our title"],
                    row["their title"],
                    row["name score"],
                ),
            )
            picked = rng.sample(pool, min(PER_BUCKET, len(pool)))
            picked.sort(key=lambda row: (row["store"], row["our title"]))
            for row in picked:
                writer.writerow(row)
            summary[label] = {"pool": len(pool), "written": len(picked)}

    print(
        json.dumps(
            {
                "path": str(out),
                "seed": SEED,
                "per_bucket": PER_BUCKET,
                "buckets": summary,
                "total_rows": sum(item["written"] for item in summary.values()),
                "encoding": "utf-8-sig (BOM, opens in Excel)",
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
