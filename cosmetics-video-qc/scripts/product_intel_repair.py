"""CHECKPOINT 6 C.2 - enqueue a "fetch missing pages" repair for one store.

The repair is a normal full-catalogue scan job whose ``details.repair`` flag
tells the worker to read only the sitemap URLs the last Partial scan did not
read, then merge them with the offers already stored.

Usage:
    python scripts/product_intel_repair.py watsans.lk            # dry run
    python scripts/product_intel_repair.py watsans.lk --apply    # enqueue
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.queue import enqueue_repair_scan  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Enqueue a missing-pages repair.")
    parser.add_argument("domain")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    store = repo.get_store_by_domain(args.domain)
    if not store:
        print(f"store not found: {args.domain}", file=sys.stderr)
        return 2
    latest = repo.list_store_scans_for_store(str(store["id"]))[:1]
    if not latest:
        print(f"no scan history for {args.domain}", file=sys.stderr)
        return 3
    last = latest[0]
    print(
        json.dumps(
            {
                "mode": "APPLY" if args.apply else "DRY-RUN",
                "domain": args.domain,
                "last_status": last.get("status"),
                "last_scope": last.get("scope"),
                "last_finished": last.get("finished_at"),
                "missing_estimate": (
                    int(last.get("expected_records") or 0)
                    - int(last.get("records_read") or 0)
                ),
            },
            indent=2,
        )
    )
    if not args.apply:
        print("dry run: nothing enqueued")
        return 0
    result = enqueue_repair_scan(str(store["id"]))
    print(
        json.dumps(
            {
                "scan_id": result["scan"]["id"],
                "jobs_created": result["jobs_created"],
                "status": result["scan"]["status"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
