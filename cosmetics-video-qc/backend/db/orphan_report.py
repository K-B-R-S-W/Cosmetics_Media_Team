"""READ-ONLY report of competitor data whose competitor no longer exists.

Before the delete-purge feature, removing a competitor deleted only its ``competitors``
row; posts, ads, snapshots and KPI rows stayed behind under the old name. This lists
them so the owner can decide. It never deletes, updates or writes anything.

  python -m db.orphan_report            # human readable
  python -m db.orphan_report --json     # machine readable

Product Intel stores with no matching competitor are listed separately for information
only (the original Cosmetics stores legitimately have none).
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from typing import Any, Iterable

from competitors.domains import normalize_domain
from competitors.scope import name_key

# table -> column that holds the competitor/account name
NAME_COLUMNS = {
    "competitor_posts": "competitor_name",
    "competitor_ads": "competitor_name",
    "competitor_account_snapshots": "competitor_name",
    "kpi_manual_metrics": "account",
    "kpi_targets": "account",
}
PAGE = 1000


def find_orphans(names_by_table: dict[str, Iterable[Any]], known_names: Iterable[Any]) -> dict[str, dict[str, int]]:
    """{table: {name: row_count}} for names with no ``competitors`` row (case-insensitive)."""
    known = {name_key(name) for name in known_names if name_key(name)}
    report: dict[str, dict[str, int]] = {}
    for table, names in names_by_table.items():
        counts: Counter[str] = Counter()
        for raw in names:
            text = str(raw or "").strip()
            if text and name_key(text) not in known:
                counts[text] += 1
        if counts:
            report[table] = dict(sorted(counts.items(), key=lambda item: (-item[1], item[0].lower())))
    return report


def stores_without_competitor(stores: Iterable[dict], competitors: Iterable[dict]) -> list[str]:
    domains = set()
    for row in competitors:
        for raw in [row.get("website_domain"), *(row.get("alternate_domains") or [])]:
            domain = normalize_domain(raw)
            if domain:
                domains.add(domain)
    return sorted(
        str(store.get("domain"))
        for store in stores
        if not store.get("is_own") and str(store.get("domain") or "").lower() not in domains
    )


def _names(db: Any, table: str, column: str) -> list[Any]:
    names: list[Any] = []
    start = 0
    while True:
        rows = (
            db.table(table).select(column).order(column).range(start, start + PAGE - 1).execute().data or []
        )
        names.extend(row.get(column) for row in rows)
        if len(rows) < PAGE:
            return names
        start += PAGE


def build_report(db: Any) -> dict[str, Any]:
    competitors = db.table("competitors").select("name,website_domain,alternate_domains").execute().data or []
    names_by_table: dict[str, list[Any]] = {}
    unavailable: list[str] = []
    for table, column in NAME_COLUMNS.items():
        try:
            names_by_table[table] = _names(db, table, column)
        except Exception:  # noqa: BLE001 - an optional table may not exist
            unavailable.append(table)
    try:
        stores = db.table("product_intel_stores").select("domain,is_own").execute().data or []
    except Exception:  # noqa: BLE001
        stores = []
    return {
        "orphans": find_orphans(names_by_table, [row.get("name") for row in competitors]),
        "stores_without_competitor": stores_without_competitor(stores, competitors),
        "tables_unavailable": unavailable,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="List competitor data left behind by deleted competitors (read only)")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    from db.client import get_db

    report = build_report(get_db())
    if args.json:
        print(json.dumps(report, indent=2))
        return 0
    if not report["orphans"]:
        print("No orphaned competitor data found.")
    for table, names in report["orphans"].items():
        print(f"\n{table}: {sum(names.values())} rows under {len(names)} name(s) with no competitor")
        for name, count in names.items():
            print(f"  {count:>7}  {name}")
    if report["stores_without_competitor"]:
        print("\nProduct Intel stores with no matching competitor (information only):")
        for domain in report["stores_without_competitor"]:
            print(f"  {domain}")
    if report["tables_unavailable"]:
        print("\nNot checked (table unavailable): " + ", ".join(report["tables_unavailable"]))
    print("\nNothing was changed. Deleting any of this needs your written approval.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
