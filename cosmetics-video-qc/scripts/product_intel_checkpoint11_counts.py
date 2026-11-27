"""CHECKPOINT 11 gate numbers, read-only.

Prints the match state counts, Strict coverage and price index per store, the
tracked URL counts and the Review Queue composition, so the checkpoint report
quotes live values rather than remembered ones.

    python scripts/product_intel_checkpoint11_counts.py
"""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import score_bucket  # noqa: E402
from product_intel.matching import accepts_match  # noqa: E402

HUMAN_REASONS = {"barcode_conflict", "ambiguous_name", "size_unknown"}
CUSTOM_STORES = ("watsans.lk", "beautyharbour.lk", "hibeauty.lk")


def tracked_urls(store_id: str) -> list[str]:
    """Tracked URLs come from verified matches only, matching the worker."""
    store_offers = {
        str(row.get("id")): row for row in repo.list_offers_for_store(store_id)
    }
    urls = []
    for match in repo.list_matches_for_store(store_id):
        if not accepts_match(match):
            continue
        offer = store_offers.get(str(match.get("offer_id") or ""))
        if offer and offer.get("source_url"):
            urls.append(str(offer["source_url"]))
    return list(dict.fromkeys(urls))


def main() -> int:
    stores = repo.list_stores(enabled_only=False)
    domains = {str(store.get("id")): store.get("domain") for store in stores}
    matches = repo.select_all(repo.MATCHES)
    variants = repo.select_all(repo.OWN_VARIANTS)
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}

    states = Counter(str(row.get("state")) for row in matches)
    by_confidence = Counter(
        f"{row.get('state')}/{row.get('confidence')}" for row in matches
    )

    # Verified split by method.
    method = Counter()
    for row in matches:
        if not accepts_match(row):
            continue
        if str(row.get("confidence")) == "barcode_verified":
            method["barcode"] += 1
        elif str(row.get("system_rule") or "") == "name_confirmed":
            method["rule"] += 1
        else:
            method["reviewer"] += 1

    # Strict coverage and price index per competitor store.
    our_prices = {
        str(row.get("id")): float(row.get("effective_price_lkr") or 0) for row in variants
    }
    coverage = {}
    ratios = {}
    for match in matches:
        if not accepts_match(match):
            continue
        store_id = str(match.get("store_id") or "")
        if not store_id:
            continue
        coverage.setdefault(domains.get(store_id) or store_id, set()).add(
            str(match.get("own_variant_id"))
        )
        offer = offers.get(str(match.get("offer_id")))
        our_price = our_prices.get(str(match.get("own_variant_id")) or "")
        if (
            offer
            and our_price
            and str(offer.get("stock_state")) == "in_stock"
            and float(offer.get("effective_price_lkr") or 0) > 0
        ):
            ratios.setdefault(domains.get(store_id) or store_id, []).append(
                float(offer["effective_price_lkr"]) / our_price
            )

    total_variants = len(variants)
    index = {
        domain: round(100 * sum(values) / len(values), 1)
        for domain, values in ratios.items()
        if values
    }
    per_store = {
        domain: {
            "verified_records": len(owned),
            "coverage_pct": round(100 * len(owned) / total_variants, 1) if total_variants else 0,
            "price_index": index.get(domain),
            "samples": len(ratios.get(domain, [])),
        }
        for domain, owned in sorted(coverage.items())
    }

    # Pending queue composition, which after the rules is the human queue.
    pending = [row for row in matches if str(row.get("state")) == "pending"]
    queue = Counter()
    buckets = defaultdict(Counter)
    for row in pending:
        detail = str(row.get("decision_detail") or row.get("reason") or "")
        queue[detail] += 1
        score = ((row.get("evidence") or {}).get("name") or {}).get("score")
        try:
            buckets[detail][score_bucket(float(score))] += 1
        except (TypeError, ValueError):
            buckets[detail]["unknown"] += 1

    payload = {
        "match_states": dict(states),
        "by_state_confidence": dict(by_confidence),
        "verified_by_method": dict(method),
        "stores_with_verified": len(coverage),
        "stores_total": len([store for store in stores if not store.get("is_own")]),
        "per_store": per_store,
        "pending_total": len(pending),
        "pending_by_detail": dict(queue),
        "pending_by_detail_bucket": {key: dict(value) for key, value in buckets.items()},
        "pending_human_only": sum(count for key, count in queue.items() if key in HUMAN_REASONS),
        "tracked_urls": {
            str(store.get("domain")): len(tracked_urls(str(store.get("id"))))
            for store in stores
            if store.get("domain") in CUSTOM_STORES
        },
        "epoch": repo.get_data_epoch(),
    }
    print(json.dumps(payload, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
