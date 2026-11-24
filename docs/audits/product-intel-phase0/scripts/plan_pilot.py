"""Compute the CHECKPOINT 1 run-by-run plan from verified prices and real catalogue sizes.

Every number here is arithmetic on facts this audit already measured:
  * the FREE-tier per-item price and start fee read from the Apify API;
  * each store's real product count from its public catalogue;
  * the Phase 0 allocation for the bucket the run belongs to.

It spends nothing and calls nothing. Its job is to show, before a single paid run, that
the proposed plan fits the account ceiling - and to make the few places where it does
NOT fit impossible to miss.

Run:
    python scripts/plan_pilot.py [--out data/pilot_plan.json]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
DATA = AUDIT_ROOT / "data"

# The TWO actors proposed at CHECKPOINT 1, with FREE-tier prices verified in this run.
# owlabee is the breadth candidate (many platforms); topapi is the cheap, variant- and
# GTIN-aware workhorse. apify/e-commerce-scraping-tool is deliberately NOT here: at
# $0.006/product it is 13x topapi and has no variant or GTIN inputs (see REPORT.md §5).
ACTORS = {
    "owlabee/ecommerce-scraper": {
        "price_per_item": Decimal("0.0007"),
        "start_fee": Decimal("0.00005"),
        "min_charge_cap": Decimal("0.05"),
    },
    "topapi/ecommerce-product-scraper": {
        "price_per_item": Decimal("0.00045"),
        "start_fee": Decimal("0"),
        "min_charge_cap": Decimal("0"),
    },
}
ALLOCATIONS = {"smoke": Decimal("0.50"), "pilot": Decimal("4.50"), "difficult": Decimal("1.00")}
ACCOUNT_CEILING = Decimal("10.00")
PHASE0_CAP = Decimal("15.00")

# Stores in the pilot, with the real catalogue size measured by the probe.
PILOT_STORES = {
    "realcosmetics.lk": 1196,      # WooCommerce, sitemap count
    "essentials.lk": 2716,
    "libertystore.lk": 3928,
    "blushme.lk": 623,
    "naturalcosmeticslk.com": 274,
    "cosmetics.lk": 1239,          # our own store, sitemap count
}
DIFFICULT_STORES = ("angelsbeauty.lk", "beautyharbour.lk")
SMOKE_STORE = "naturalcosmeticslk.com"   # the smallest pilot store
SMALLEST_UNCAPPED = "blushme.lk"


def money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def cost(actor: str, items: int) -> Decimal:
    spec = ACTORS[actor]
    return money(spec["price_per_item"] * Decimal(items) + spec["start_fee"])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compute the CHECKPOINT 1 plan")
    parser.add_argument("--out", default=str(DATA / "pilot_plan.json"))
    args = parser.parse_args(argv)

    plan = {"generated_at": datetime.now(timezone.utc).isoformat(), "runs": []}
    # A bucket allocation is a TOTAL for that actor across every run in the bucket,
    # not a per-run allowance. The brief's arithmetic only reaches its $15.00 ceiling
    # if it is read that way: (0.50 + 4.50 + 1.00) * 2 actors + 3.00 reserve = 15.00.
    bucket_remaining = {
        actor: {bucket: ALLOCATIONS[bucket] for bucket in ALLOCATIONS}
        for actor in ACTORS
    }

    def add(actor: str, bucket: str, store: str, items: int | None, purpose: str) -> dict:
        remaining = bucket_remaining[actor][bucket]
        if items is None:
            # Charge-cap-only run: the worst case is the cap we set. Capping at the
            # bucket's REMAINING money is the only way this can be bounded honestly.
            worst = money(remaining)
        else:
            worst = cost(actor, items)
        fits = worst <= remaining
        run = {
            "actor": actor,
            "bucket": bucket,
            "store": store,
            "purpose": purpose,
            "max_items": items,
            "worst_case_usd": str(worst),
            "bucket_remaining_before_usd": str(money(remaining)),
            "fits_bucket": fits,
        }
        if fits:
            bucket_remaining[actor][bucket] = remaining - worst
            run["bucket_remaining_after_usd"] = str(money(bucket_remaining[actor][bucket]))
        else:
            run["bucket_remaining_after_usd"] = str(money(remaining))
        plan["runs"].append(run)
        return run

    # 1. Smoke tests: 25 items on the smallest pilot store, per actor.
    for actor in ACTORS:
        add(actor, "smoke", SMOKE_STORE, 25, "smoke test: confirm billing mechanics and caps")

    # 2. The smallest store run UNCAPPED by items, reserved BEFORE the capped shares.
    #    Testing real coverage requires one run whose item count is not limited by us,
    #    so it gets its money first instead of being starved by the capped runs.
    for actor in ACTORS:
        add(
            actor, "pilot", SMALLEST_UNCAPPED,
            PILOT_STORES[SMALLEST_UNCAPPED],
            "pilot: smallest store with NO item cap, to measure real coverage",
        )

    # 3. Capped pilot runs share what the bucket has left after the uncapped run.
    for actor in ACTORS:
        spec = ACTORS[actor]
        remaining = bucket_remaining[actor]["pilot"]
        stores_to_cap = [s for s in PILOT_STORES if s != SMALLEST_UNCAPPED]
        total_products = sum(PILOT_STORES[store] for store in stores_to_cap)
        affordable = int(
            (remaining - spec["start_fee"] * len(stores_to_cap)) / spec["price_per_item"]
        )
        share = max(0.0, affordable / total_products) if total_products else 0.0
        for store in stores_to_cap:
            size = PILOT_STORES[store]
            items = int(size * share)
            if items < 1:
                add(actor, "pilot", store, None,
                    f"pilot: SKIPPED, no money left in the bucket for {store}")
                continue
            add(
                actor, "pilot", store, items,
                f"pilot: {items} of {size} products "
                f"({100 * items / size:.0f}% of that store, {100 * share:.0f}% of the set)",
            )

    # 4. Difficult stores: default configuration, charge cap only.
    for actor in ACTORS:
        for store in DIFFICULT_STORES:
            add(actor, "difficult", store, None,
                "difficult store: default configuration, charge cap only")

    plan["totals"] = {
        actor: {
            "bucket_spend_usd": {
                bucket: str(money(ALLOCATIONS[bucket] - bucket_remaining[actor][bucket]))
                for bucket in ALLOCATIONS
            },
            "bucket_unused_usd": {
                bucket: str(money(bucket_remaining[actor][bucket]))
                for bucket in ALLOCATIONS
            },
            "all_runs_fit": all(
                run["fits_bucket"] for run in plan["runs"] if run["actor"] == actor
            ),
        }
        for actor in ACTORS
    }
    planned = sum(
        ALLOCATIONS[bucket] - bucket_remaining[actor][bucket]
        for actor in ACTORS
        for bucket in ALLOCATIONS
    )
    plan["grand_total"] = {
        "planned_spend_usd": str(money(planned)),
        "phase0_cap_usd": str(PHASE0_CAP),
        "account_ceiling_usd": str(ACCOUNT_CEILING),
        "effective_cap_usd": str(min(PHASE0_CAP, ACCOUNT_CEILING)),
        "reserve_unused_usd": "3.00",
        "fits_effective_cap": planned <= min(PHASE0_CAP, ACCOUNT_CEILING),
    }

    destination = Path(args.out)
    destination.write_text(json.dumps(plan, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"{'actor':32} {'bucket':10} {'store':23} {'items':6} {'worst':7} left   fits")
    for run in plan["runs"]:
        print(
            f"{run['actor']:32} {run['bucket']:10} {run['store']:23} "
            f"{str(run['max_items'] or 'uncap'):6} {run['worst_case_usd']:7} "
            f"{run['bucket_remaining_after_usd']:6} {run['fits_bucket']}"
        )
    print()
    for actor, totals in plan["totals"].items():
        spend = totals["bucket_spend_usd"]
        print(f"{actor:32} spend {spend}  all_fit={totals['all_runs_fit']}")
    print()
    print(f"{'GRAND TOTAL':32} ${plan['grand_total']['planned_spend_usd']} "
          f"(cap ${plan['grand_total']['effective_cap_usd']}, "
          f"reserve ${plan['grand_total']['reserve_unused_usd']} unused)")
    print(f"{'fits effective cap':32} {plan['grand_total']['fits_effective_cap']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
