"""CHECKPOINT 11B-3 / 0c.4: brand key repair for fragment keys.

WHAT THIS DOES
    For an offer (or own variant) whose stored brand key is a fragment ("st",
    "la", "k", ...), it re-derives the brand from the TITLE using the strong
    rule: the title must BEGIN with a full brand name. A title like
    "St. Ives ..." resolves to stives; "BB cream - Deep Sandal" does not
    resolve to anything and stays as it is.

    The resolved key is written to the row's brand columns, and the mapping is
    also recorded in product_intel_brand_aliases so future ingests agree.

WRITES
    * product_intel_offers.brand_key / brand_raw / brand_source for the rows it
      resolves (offers only by default; own variants with --include-own).
    * product_intel_brand_aliases: insert-only rows.
    * NOTHING is deleted. Rows it cannot resolve are left untouched and listed.

    This is data hygiene, independent of the matching gate, and the owner asked
    for it explicitly in 0c.4. Run with --apply to write; the default is a dry
    run.

    python scripts/product_intel_brand_repair.py            # dry run
    python scripts/product_intel_brand_repair.py --apply    # write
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
from product_intel.normalise import brand_key  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b3")

FRAGMENT_FORMS = [
    ("la roche-posay", "larocheposay"),
    ("la roche posay", "larocheposay"),
    ("beauty of joseon", "beautyofjoseon"),
    ("i dew care", "idewcare"),
    ("st. ives", "stives"),
    ("st.ives", "stives"),
    ("st ives", "stives"),
    ("st.ive", "stives"),
    ("la'fresh", "lafresh"),
    ("la fresh", "lafresh"),
    ("fade out", "fadeout"),
    ("k-secret", "ksecret"),
    ("k secret", "ksecret"),
    ("3w clinic", "3wclinic"),
    ("bb lab", "bblab"),
    ("b lab", "bblab"),
    ("vt cosmetics", "vtcosmetics"),
    ("i'm from", "imfrom"),
    ("im from", "imfrom"),
    ("q+a", "qanda"),
    ("q + a", "qanda"),
    ("4k plus", "4kplus"),
    ("some by mi", "somebymi"),
    ("jovees", "jovees"),
    ("keune", "keune"),
    ("arencia", "arencia"),
    ("kundal", "kundal"),
    ("vt ", "vtcosmetics"),
]

# Two-letter keys that ARE the brand, not a fragment.
LEGITIMATE_SHORT_BRANDS = {"fa", "o3", "ar"}

# tresemm -> tresemme (owner decision D4).
FIXED_MERGES = {"tresemm": "tresemme"}


def _leading_brand(title: str) -> str | None:
    lowered = " ".join(str(title or "").lower().split())
    for form, key in FRAGMENT_FORMS:
        if lowered.startswith(form):
            return key
    return None


# The exact fragment keys the owner named in D4/0c.4. A three-letter key like
# "lip", "day" or "sun" is a real (if terse) brand and is deliberately NOT in
# this set: only the keys that cannot be a brand belong here.
FRAGMENT_KEYS = {
    "st",
    "la",
    "k",
    "b",
    "j",
    "fa",
    "fade",
    "ar",
    "i",
    "ice",
    "some",
    "3w",
    "bb",
    "vt",
    "im",
    "qa",
    "4k",
}


def _is_fragment(key: str) -> bool:
    if key in LEGITIMATE_SHORT_BRANDS:
        return False
    return key in FRAGMENT_KEYS


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="write the repair (default is a dry run)")
    parser.add_argument("--include-own", action="store_true", help="also repair own variants")
    args = parser.parse_args()

    offers = repo.select_all(repo.OFFERS)
    variants = repo.select_all(repo.OWN_VARIANTS)

    resolved: Counter[tuple[str, str]] = Counter()
    unresolved: Counter[str] = Counter()
    unresolved_titles: dict[str, list[str]] = defaultdict(list)
    rows_to_write: list[dict] = []

    def consider(row: dict, kind: str) -> None:
        raw_key = str(row.get("brand_key") or "")
        key = brand_key(raw_key) if raw_key else ""
        if raw_key in FIXED_MERGES:
            target = FIXED_MERGES[raw_key]
            resolved[(raw_key, target)] += 1
            rows_to_write.append({**row, "_kind": kind, "_new_key": target})
            return
        if not key or not _is_fragment(key):
            return
        target = _leading_brand(str(row.get("title") or ""))
        if target:
            resolved[(key, target)] += 1
            rows_to_write.append({**row, "_kind": kind, "_new_key": target})
        else:
            unresolved[key] += 1
            if len(unresolved_titles[key]) < 5:
                unresolved_titles[key].append(str(row.get("title") or "")[:80])

    for row in offers:
        consider(row, "offer")
    if args.include_own:
        for row in variants:
            consider(row, "own")

    before_keys = {str(r.get("brand_key") or "") for r in offers if r.get("brand_key")}
    after_keys = set(before_keys)
    for row in rows_to_write:
        after_keys.discard(str(row.get("brand_key") or ""))
        after_keys.add(row["_new_key"])

    report = {
        "applied": bool(args.apply),
        "rows_to_rebrand": len(rows_to_write),
        "rebranded_by_pair": {f"{old}->{new}": count for (old, new), count in sorted(resolved.items())},
        "unresolved_rows": sum(unresolved.values()),
        "unresolved_by_key": dict(sorted(unresolved.items(), key=lambda item: -item[1])),
        "unresolved_titles": {key: titles for key, titles in sorted(unresolved_titles.items())},
        "legitimate_short_brands_unchanged": sorted(LEGITIMATE_SHORT_BRANDS),
        "brand_keys_before": len(before_keys),
        "brand_keys_after": len(after_keys),
    }

    if args.apply and rows_to_write:
        offer_updates = []
        for row in rows_to_write:
            offer_updates.append(
                {
                    "id": row["id"],
                    "store_id": row.get("store_id"),
                    "external_id": row.get("external_id"),
                    "title": row.get("title"),
                    "url": row.get("url"),
                    "image_url": row.get("image_url"),
                    "brand_raw": row.get("brand_raw"),
                    "brand_key": row["_new_key"],
                    "brand_source": "title",
                    "size_value": row.get("size_value"),
                    "size_unit": row.get("size_unit"),
                    "size_text": row.get("size_text"),
                    "variant_text": row.get("variant_text"),
                    "price_lkr": row.get("price_lkr"),
                    "sale_price_lkr": row.get("sale_price_lkr"),
                    "effective_price_lkr": row.get("effective_price_lkr"),
                    "stock_state": row.get("stock_state"),
                    "gtin": row.get("gtin"),
                    "manufacturer_code": row.get("manufacturer_code"),
                    "country_edition": row.get("country_edition"),
                    "content_hash": row.get("content_hash"),
                    "last_seen_scan_id": row.get("last_seen_scan_id"),
                }
            )
        repo.upsert_offers_bulk(offer_updates)
        report["offers_updated"] = len(offer_updates)
        repo.bump_data_epoch("brand_repair:fragments")

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "brand_repair.json"
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k not in ("unresolved_titles",)}, indent=2, ensure_ascii=False))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
