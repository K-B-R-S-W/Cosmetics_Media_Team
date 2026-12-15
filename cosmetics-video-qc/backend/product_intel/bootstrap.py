"""Product-list bootstrap: search every competitor store for every one of OUR products.

Product Intel tracks the products of the company that owns the deployment (read from its
own store), not the competitors' whole catalogues. After our own store has been scanned
once, this queues one "Search stores" job per product that has never been searched. The
existing worker runs them one at a time, resumable (a stale job is closed and a re-run
queues only what is missing), and every result is a SUGGESTION a person accepts or
rejects in the Review queue; matches are never written automatically because the review
audit trail records who decided.

Bulk searches are direct-only: they spend no Bright Data credit (see search.run_search).

  python -m product_intel.bootstrap --dry-run        # how many products would be queued
  python -m product_intel.bootstrap --limit 50       # queue the first 50
  python -m product_intel.bootstrap                  # queue them all

The command only queues work. It does not start or wake the worker.
"""

from __future__ import annotations

import argparse
from typing import Any

from product_intel import repository as repo

# Shaped like a normal store entry so the Search stores panel can show a queued job.
MARK = {"bootstrap": True, "status": "queued", "store_id": None, "domain": "All competitor stores", "message": None, "found": 0}


def products_to_search(db: Any = None, *, limit: int | None = None) -> list[str]:
    """Own product ids that have never had a search job, oldest first."""
    products = repo.select_all(repo.OWN_PRODUCTS, select="id,created_at", order="created_at", db=db)
    done = repo.searched_product_ids(db=db)
    ids = [str(row["id"]) for row in products if str(row["id"]) not in done]
    return ids[:limit] if limit is not None else ids


def enqueue_bootstrap(db: Any = None, *, limit: int | None = None, dry_run: bool = False) -> dict[str, Any]:
    stores = [row for row in repo.list_stores(db=db) if not row.get("is_own")]
    ids = products_to_search(db, limit=limit)
    if not stores:
        return {"products": len(ids), "queued": 0, "stores": 0, "note": "no enabled competitor stores to search"}
    if dry_run or not ids:
        return {"products": len(ids), "queued": 0, "stores": len(stores), "dry_run": dry_run}
    queued = repo.create_searches(
        [{"own_product_id": product_id, "status": "queued", "stores": [dict(MARK)]} for product_id in ids],
        db=db,
    )
    return {"products": len(ids), "queued": queued, "stores": len(stores), "dry_run": False}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Queue 'Search stores' for every own product never searched")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    outcome = enqueue_bootstrap(limit=args.limit, dry_run=args.dry_run)
    print(outcome)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
