"""CHECKPOINT 11B-2: the prefix-pair brand review file (READ ONLY).

The owner asked for the ~105 prefix pairs; the export actually holds 1,731
distinct brand keys, so this file is limited to the pairs that matter: at least
one key is a brand we carry or one of the 31 priority brands. Every other prefix
pair stays separate for now.

For each pair it writes both keys, offer counts, the stores, three sample titles
per key, whether both keys appear in the same store, and a recommendation.

    python scripts/product_intel_brand_review.py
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

from product_intel import repository as repo  # noqa: E402
from product_intel.normalise import brand_key  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b2")
CSV_PATH = OUT / "brand_prefix_review.csv"
JSON_PATH = OUT / "brand_review.json"


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    domains = {sid: row.get("domain") for sid, row in stores.items()}
    offers = repo.select_all(repo.OFFERS)
    variants = repo.select_all(repo.OWN_VARIANTS)
    priority = repo.get_priority_brands()
    priority_keys = {brand_key(name) for name in priority}

    counts: Counter[str] = Counter()
    labels: dict[str, str] = {}
    stores_by_key: dict[str, Counter] = defaultdict(Counter)
    titles_by_key: dict[str, list[str]] = defaultdict(list)
    carried: Counter[str] = Counter()

    for row in offers:
        key = brand_key(row.get("brand_key") or row.get("brand_raw"))
        if not key:
            continue
        counts[key] += 1
        if key not in labels and row.get("brand_raw"):
            labels[key] = str(row["brand_raw"])
        store = domains.get(str(row.get("store_id"))) or "?"
        stores_by_key[key][store] += 1
        if row.get("title") and len(titles_by_key[key]) < 3:
            titles_by_key[key].append(str(row["title"]))

    for row in variants:
        key = brand_key(row.get("brand_key") or row.get("brand_raw"))
        if not key:
            continue
        carried[key] += 1
        if key not in labels and row.get("brand_raw"):
            labels[key] = str(row["brand_raw"])

    carried_keys = {key for key, count in carried.items() if count}
    all_keys = sorted(counts)
    pairs = []
    for index, left in enumerate(all_keys):
        for right in all_keys[index + 1 :]:
            if not (right.startswith(left) or left.startswith(right)):
                continue
            short, long = (left, right) if len(left) <= len(right) else (right, left)
            if short not in carried_keys and short not in priority_keys and long not in carried_keys and long not in priority_keys:
                continue
            shared = set(stores_by_key[short]) & set(stores_by_key[long])
            pairs.append(
                {
                    "short_key": short,
                    "long_key": long,
                    "short_offers": counts[short],
                    "long_offers": counts[long],
                    "short_stores": len(stores_by_key[short]),
                    "long_stores": len(stores_by_key[long]),
                    "short_store_list": ", ".join(sorted(stores_by_key[short])),
                    "long_store_list": ", ".join(sorted(stores_by_key[long])),
                    "short_samples": " | ".join(titles_by_key[short]),
                    "long_samples": " | ".join(titles_by_key[long]),
                    "both_in_same_store": "yes" if shared else "no",
                    "shared_stores": ", ".join(sorted(shared)),
                    "we_carry_short": carried[short],
                    "we_carry_long": carried[long],
                    "recommendation": _recommend(short, long, counts, carried, shared, priority_keys),
                }
            )
    pairs.sort(key=lambda row: -(row["short_offers"] + row["long_offers"]))

    fieldnames = list(pairs[0].keys()) if pairs else ["short_key"]
    with CSV_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(pairs)

    # The reconciliation the owner asked for: 857 vs 1,731.
    payload = {
        "brand_keys_with_offers": len(counts),
        "brand_keys_we_carry": len(carried_keys),
        "priority_brands_configured": len(priority),
        "prefix_pairs_total": _all_prefix_pairs(all_keys),
        "prefix_pairs_in_review_file": len(pairs),
        "brand_keys_from_export_reference": 1731,
        "csv": str(CSV_PATH),
    }
    JSON_PATH.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(json.dumps(payload, indent=2))
    return 0


def _all_prefix_pairs(keys: list[str]) -> int:
    total = 0
    for index, left in enumerate(keys):
        for right in keys[index + 1 :]:
            if right.startswith(left) or left.startswith(right):
                total += 1
    return total


SUFFIX_SUB_BRANDS = ("men", "women", "baby", "kids", "junior", "pro", "professional")


def _one_edit_apart(left: str, right: str) -> bool:
    """True when one key is a single insertion/deletion/substitution of the other."""
    if abs(len(left) - len(right)) > 1:
        return False
    short, long = (left, right) if len(left) <= len(right) else (right, left)
    if len(short) == len(long):
        return sum(a != b for a, b in zip(short, long)) == 1
    index = 0
    while index < len(short) and short[index] == long[index]:
        index += 1
    return short[index:] == long[index + 1 :]


def _recommend(short, long, counts, carried, shared, priority_keys) -> str:
    """A conservative recommendation; the owner decides every merge."""
    short_count = counts[short]
    long_count = counts[long]
    # A one-character typo on a key with only a handful of offers is a spelling
    # error, not a brand.
    if _one_edit_apart(short, long) and min(short_count, long_count) <= 3:
        return "merge (likely typo)"
    # Sub-brands stay separate even when one key is a prefix of the other.
    suffix = long[len(short):] if long.startswith(short) else ""
    if suffix in SUFFIX_SUB_BRANDS:
        return "sub-brand (keep separate, owner decision)"
    # A one- or two-letter key is a parse fragment, not a brand.
    if len(short) <= 2:
        return "keep separate (fragment, not a brand)"
    if short in priority_keys or long in priority_keys:
        if short_count and long_count and min(short_count, long_count) >= 3:
            return "sub-brand (check: one is a priority brand)"
        return "keep separate (priority brand)"
    if not shared and (short_count <= 2 or long_count <= 2):
        return "keep separate (tiny keys, never seen together)"
    if short_count and long_count and max(short_count, long_count) >= 10 * max(1, min(short_count, long_count)):
        return "merge (one key is a rare truncation of the other)"
    if carried[short] and not carried[long]:
        return "sub-brand (we carry the short key only)"
    if carried[long] and not carried[short]:
        return "sub-brand (we carry the long key only)"
    return "keep separate (both plausible brands)"


if __name__ == "__main__":
    raise SystemExit(main())
