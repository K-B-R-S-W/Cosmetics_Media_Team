"""CHECKPOINT 6 C.3 - tracked-mode volume for the custom stores.

Reports, per store: how many tracked URLs tracked mode would fetch, and the
estimated duration at the measured per-request rate. Optionally enqueues and
runs tracked mode for one store.

Usage:
    python scripts/product_intel_tracked.py                 # report all three
    python scripts/product_intel_tracked.py watsans.lk --apply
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
from product_intel.matching import accepts_match  # noqa: E402
from product_intel.queue import enqueue_scan  # noqa: E402

# Seconds per page on the full runs of 26 Nov 2026 (watsans 4,630/2,782,
# beautyharbour 552/386, hibeauty 37/36) plus the 1 s politeness floor.
SECONDS_PER_PAGE = {
    "watsans.lk": 1.66,
    "beautyharbour.lk": 1.43,
    "hibeauty.lk": 1.03,
}
POLITENESS_FLOOR = 1.0


def tracked_urls(store_id: str) -> list[str]:
    """Tracked URLs come from verified matches only (barcode or confirmed)."""
    offers = {str(row.get("id")): row for row in repo.list_offers_for_store(store_id)}
    urls = []
    for match in repo.list_matches_for_store(store_id):
        if not accepts_match(match):
            continue
        offer = offers.get(str(match.get("offer_id") or ""))
        if offer and offer.get("source_url"):
            urls.append(str(offer["source_url"]))
    return list(dict.fromkeys(urls))


def report(domains: list[str]) -> list[dict]:
    rows = []
    for domain in domains:
        store = repo.get_store_by_domain(domain)
        if not store:
            continue
        urls = tracked_urls(str(store["id"]))
        per_page = max(SECONDS_PER_PAGE.get(domain, 1.5), POLITENESS_FLOOR)
        rows.append(
            {
                "domain": domain,
                "tracked_urls": len(urls),
                "seconds_per_page": per_page,
                "estimated_seconds": round(len(urls) * per_page),
                "estimated_minutes": round(len(urls) * per_page / 60, 1),
            }
        )
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Tracked-mode volume report.")
    parser.add_argument("domain", nargs="?", help="store to run tracked mode for")
    parser.add_argument("--apply", action="store_true", help="enqueue tracked mode")
    args = parser.parse_args()

    domains = ["watsans.lk", "beautyharbour.lk", "hibeauty.lk"]
    print(json.dumps(report(domains), indent=2))

    if not args.apply:
        print("dry run: nothing enqueued")
        return 0
    if not args.domain:
        print("--apply needs a domain", file=sys.stderr)
        return 2
    store = repo.get_store_by_domain(args.domain)
    if not store:
        print(f"store not found: {args.domain}", file=sys.stderr)
        return 3
    result = enqueue_scan(
        [str(store["id"])],
        mode="tracked",
        scope="tracked",
        triggered_by=None,
    )
    print(
        json.dumps(
            {
                "scan_id": result["scan"]["id"],
                "status": result["scan"]["status"],
                "jobs_created": result["jobs_created"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
