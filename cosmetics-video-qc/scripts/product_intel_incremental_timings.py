"""CHECKPOINT 12 H: per-phase timings for a tracked run, full vs incremental.

Runs both matching paths in memory on a realistic tracked-run offer set (the
offers a tracked scan would return) and reports the phase breakdown the design
note asks for. READ ONLY.

    python scripts/product_intel_incremental_timings.py
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.matching import generate_candidates, offer_input_hash  # noqa: E402
from product_intel.matching_service import changed_offers  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint12")
TRACKED_OFFERS = 21  # the CHECKPOINT 10 measured tracked run


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    own = repo.select_all(repo.OWN_VARIANTS)

    # The worst case for a tracked run: a big store whose whole catalogue would be
    # re-matched today. Pick per store so the numbers are not one store's luck.
    per_store = {}
    for offer in repo.select_all(repo.OFFERS):
        per_store.setdefault(str(offer.get("store_id")), []).append(offer)

    results = []
    for store_id, offers in sorted(per_store.items(), key=lambda item: -len(item[1]))[:4]:
        domain = (stores.get(store_id) or {}).get("domain")
        tracked = offers[:TRACKED_OFFERS]
        previous = {
            (row.get("store_id"), row.get("external_product_id"), row.get("variant_key")): offer_input_hash(row)
            for row in tracked
        }

        started = time.perf_counter()
        full_candidates = generate_candidates(own, offers)
        full_sec = time.perf_counter() - started

        started = time.perf_counter()
        changed = changed_offers(tracked, previous_input_hash=previous)
        hash_sec = time.perf_counter() - started

        started = time.perf_counter()
        incremental_candidates = generate_candidates(own, changed)
        incremental_sec = time.perf_counter() - started

        results.append(
            {
                "store": domain,
                "offers_in_store": len(offers),
                "tracked_offers": len(tracked),
                "full_candidates": len(full_candidates),
                "full_sec": round(full_sec, 4),
                "incremental_changed_offers": len(changed),
                "incremental_candidates": len(incremental_candidates),
                "hash_compare_sec": round(hash_sec, 6),
                "incremental_sec": round(hash_sec + incremental_sec, 4),
                "speedup": round(full_sec / (hash_sec + incremental_sec), 1)
                if (hash_sec + incremental_sec) > 0
                else None,
                "note": "unchanged tracked offers generate no candidates, so a tracked run does no matching work",
            }
        )
        print(f"{domain}: full {full_sec:.3f}s vs incremental {hash_sec + incremental_sec:.4f}s", flush=True)

    payload = {"tracked_offers": TRACKED_OFFERS, "stores": results}
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "incremental_timings.json"
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(json.dumps(payload, indent=2))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
