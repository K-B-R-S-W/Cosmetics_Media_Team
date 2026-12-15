"""Label a database with its company, and (on a fresh database only) drop the unused seed.

  python -m db.company_init supplement-vault            # dry run: shows what it would do
  python -m db.company_init supplement-vault --apply    # writes the company key
  python -m db.company_init supplement-vault --apply --remove-seed-stores

``--remove-seed-stores`` exists because migration 032 (applied, checksum-pinned, so it
cannot be edited) seeds Cosmetics' 17 stores into every new database. On a NEW company's
database those are wrong. Only stores that have never been used are removed: no scans, no
jobs, no offers, no matches, no own-store flag. Anything else is left and listed.

It refuses to change a key that is already set to a different company.
"""

from __future__ import annotations

import argparse
from typing import Any

from company_guard import KEY_RE, normalise_key, read_database_company, write_database_company

CHILD_TABLES = (
    ("product_intel_store_scans", "store_id"),
    ("product_intel_scan_jobs", "store_id"),
    ("product_intel_offers", "store_id"),
    ("product_intel_matches", "store_id"),
)


def untouched_seed_stores(db: Any) -> tuple[list[dict], list[dict]]:
    """(removable, kept) product_intel_stores rows."""
    stores = db.table("product_intel_stores").select("id,domain,is_own").execute().data or []
    removable: list[dict] = []
    kept: list[dict] = []
    for store in stores:
        used = bool(store.get("is_own"))
        if not used:
            for table, column in CHILD_TABLES:
                rows = db.table(table).select("id").eq(column, store["id"]).limit(1).execute().data or []
                if rows:
                    used = True
                    break
        (kept if used else removable).append(store)
    return removable, kept


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Set the company key of a database")
    parser.add_argument("company")
    parser.add_argument("--apply", action="store_true", help="write; default is a dry run")
    parser.add_argument("--remove-seed-stores", action="store_true")
    args = parser.parse_args(argv)
    key = normalise_key(args.company)
    if not key or not KEY_RE.match(key):
        print("Company must be lowercase letters, digits and dashes.")
        return 2
    from db.client import get_db

    db = get_db()
    current = read_database_company(db)
    if current and current != key:
        print(f"Refusing: this database already belongs to '{current}', not '{key}'.")
        return 1
    print(f"Database company key: {current or '(none)'} -> {key}")
    if current != key:
        print("  will write the key" if args.apply else "  dry run: would write the key")
        if args.apply:
            write_database_company(db, key)
    if args.remove_seed_stores:
        removable, kept = untouched_seed_stores(db)
        print(f"Unused seeded stores: {len(removable)}; stores in use (kept): {len(kept)}")
        for store in removable:
            print(f"  {'removing' if args.apply else 'would remove'} {store['domain']}")
            if args.apply:
                db.table("product_intel_stores").delete().eq("id", store["id"]).execute()
    if not args.apply:
        print("Dry run only. Add --apply to write.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
