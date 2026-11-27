"""Seed the priority brand list and report brand-hygiene before/after counts.

Read-only apart from the single ``product_intel_priority_brands`` settings key.

    python scripts/product_intel_brand_hygiene.py           # report only
    python scripts/product_intel_brand_hygiene.py --apply   # seed the setting
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter

from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.normalise import brand_key  # noqa: E402
from product_intel.priority_brands import DEFAULT_PRIORITY_BRANDS, PRIORITY_BRANDS  # noqa: E402


def _legacy_key(raw) -> str:
    """The pre-change rule: strip to alphanumerics and reject only generic words."""
    import re

    from product_intel.normalise import GENERIC_BRANDS, normalise_text

    value = re.sub(r"[^a-z0-9]+", "", normalise_text(raw))
    if not value or value in GENERIC_BRANDS:
        return ""
    return value


def counts() -> dict:
    offers = repo.select_all(repo.OFFERS)
    own = repo.select_all(repo.OWN_VARIANTS)
    before = Counter()
    after = Counter()
    excluded_new = Counter()
    for row in offers + own:
        raw = row.get("brand_key") or row.get("brand_raw")
        old = _legacy_key(raw)
        new = brand_key(raw)
        if old:
            before[old] += 1
        if new:
            after[new] += 1
        elif old:
            excluded_new[old] += 1
    return {
        "rows": len(offers) + len(own),
        "brands_before": len(before),
        "brands_after": len(after),
        "excluded_rows": sum(excluded_new.values()),
        "excluded_keys": dict(excluded_new.most_common(20)),
        "priority_present_before": {key: before.get(key, 0) for key, _label in PRIORITY_BRANDS},
        "priority_present_after": {key: after.get(key, 0) for key, _label in PRIORITY_BRANDS},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Priority brands and brand hygiene.")
    parser.add_argument("--apply", action="store_true", help="write the settings key")
    args = parser.parse_args()

    report = counts()
    print("rows:", report["rows"])
    print("brands before:", report["brands_before"])
    print("brands after:", report["brands_after"])
    print("rows that stop being a brand:", report["excluded_rows"])
    print("top excluded keys:", report["excluded_keys"])
    print()
    for key, label in PRIORITY_BRANDS:
        print(
            f"{label:18s} {key:16s} before={report['priority_present_before'][key]:5d} "
            f"after={report['priority_present_after'][key]:5d}"
        )

    if args.apply:
        saved = repo.set_priority_brands(list(DEFAULT_PRIORITY_BRANDS))
        repo.bump_data_epoch("brand_hygiene:priority_brands")
        print()
        print(f"seeded {len(saved)} priority brands in {repo.PRIORITY_BRANDS_KEY}")
    else:
        print()
        print("dry run: nothing written")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
