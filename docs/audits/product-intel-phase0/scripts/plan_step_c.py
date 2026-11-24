"""CHECKPOINT 2 plan — every proposed run, priced, and proven to fit the cap.

A charge cap is what bounds a run, so the SUM of the caps is the worst-case total. The
first draft of the six-run plan set each cap to $0.50 by habit and summed to more than
the $4.00 Step C budget. This script sizes each cap from the expected cost instead:

    expected = max_items * price_per_product
    cap      = max($0.05, expected * 1.8)     # headroom for a re-read, still tight

and then PROVES the total fits, using the same ledger gate the runner uses. If it does
not fit, it says so instead of quietly proposing an unaffordable plan.

Run:
    python scripts/plan_step_c.py [--out data/step_c_plan.json]
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ledger import ActorPrice, BudgetRefused, Ledger, money  # noqa: E402

AUDIT_ROOT = Path(__file__).resolve().parent.parent
PRICE = Decimal("0.00045")
ACTOR = "topapi/ecommerce-product-scraper"
MIN_CAP = Decimal("0.05")
# A charge cap of 1.25x the expected cost leaves room for an extra product page or two
# without inflating the worst case the way a flat $0.50-per-run habit did.
HEADROOM = Decimal("1.25")

# The six-step plan from the brief, in its own proposed order. ``expect`` is the count
# the run is checked against; it is None where no reliable expected count exists.
PLAN = [
    {
        "n": 1, "mode": "compare", "target": "cosmetics.lk",
        "label": "compare with the manual apify run (availability, SKU/GTIN, variants, "
                 "compare-at, duplicates, off-site rows)",
        "max_items": 25, "expect": None,
    },
    {
        "n": 2, "mode": "collection",
        "target": "https://cosmetics.lk/collections/cosrx-in-sri-lanka",
        "label": "collection URL + count check",
        "max_items": 25, "expect": 22,
    },
    {
        "n": 3, "mode": "collection",
        "target": "https://orionxoxo.lk/collections/vendors?q=Beauty%20of%20Joseon",
        "label": "Shopify /collections/vendors?q= vendor route",
        "max_items": 50, "expect": None,
    },
    {
        "n": 4, "mode": "collection",
        "target": "https://realcosmetics.lk/product-category/aplb/",
        "label": "WooCommerce category pagination",
        "max_items": 50, "expect": None,
    },
    {
        "n": 5, "mode": "store", "target": "naturalcosmeticslk.com",
        "label": "pilot store (smallest, full catalogue)",
        "max_items": 274, "expect": 274,
    },
    {
        "n": 6, "mode": "store", "target": "blushme.lk",
        "label": "pilot store (full catalogue)",
        "max_items": 623, "expect": 623,
    },
    {
        "n": 7, "mode": "store", "target": "cosmetics.lk",
        "label": "our own store (full sitemap count, /products.json is 403)",
        "max_items": 1239, "expect": 1239,
    },
    {
        "n": 8, "mode": "store", "target": "realcosmetics.lk",
        "label": "pilot store (WooCommerce)",
        "max_items": 1196, "expect": 1196,
    },
    {
        "n": 9, "mode": "store", "target": "essentials.lk",
        "label": "pilot store",
        "max_items": 2716, "expect": 2716,
    },
    {
        "n": 10, "mode": "store", "target": "libertystore.lk",
        "label": "pilot store (largest)",
        "max_items": 3928, "expect": 3928,
    },
    {
        "n": 11, "mode": "store", "target": "angelsbeauty.lk",
        "label": "difficult store, default config",
        "max_items": 510, "expect": 510,
    },
    {
        "n": 12, "mode": "store", "target": "beautyharbour.lk",
        "label": "difficult store (custom PHP, not Shopify), default config",
        "max_items": 386, "expect": 386,
    },
]


def cap_for(max_items: int) -> Decimal:
    """Charge cap for one run: expected cost with modest headroom, floored at the minimum.

    The floor exists because a $0.0001 charge cap is meaningless; Apify itself will not
    charge below one product. The cap is what bounds the run, so this is also the number
    the ledger holds as the worst case.
    """
    expected = PRICE * Decimal(max_items)
    return money(max(expected * HEADROOM, MIN_CAP))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Price the CHECKPOINT 2 run plan")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "step_c_plan.json"))
    args = parser.parse_args(argv)

    ledger = Ledger.load()
    price = ActorPrice(
        actor=ACTOR,
        price_per_item_usd=PRICE,
        start_fee_usd=Decimal("0"),
        primary_event="product",
        accepts_max_total_charge=True,
    )

    rows = []
    for step in PLAN:
        expected = PRICE * Decimal(step["max_items"])
        cap = cap_for(step["max_items"])
        rows.append({
            **step,
            "actor": ACTOR,
            "expected_cost_usd": str(money(expected)),
            "charge_cap_usd": str(cap),
            "bucket": "step_c",
        })
    total = sum(Decimal(row["charge_cap_usd"]) for row in rows)

    # The full 12-run plan does not fit, so the plan is built as a PRIORITY PREFIX in the
    # brief's own order: steps 1-4 are cheap mechanism tests, then stores from smallest to
    # largest, then the two difficult stores. A run is admitted only if the money is still
    # there, using the same ledger gate the runner uses. Everything after the cut is
    # reported as DEFERRED with the reason, never silently dropped.
    probe = Ledger(json.loads(json.dumps(ledger.data)))
    gate_results = []
    admitted = Decimal("0")
    for row in rows:
        try:
            probe.check(
                actor=ACTOR, bucket="step_c", price=price,
                max_items=row["max_items"],
                max_total_charge_usd=Decimal(row["charge_cap_usd"]),
            )
        except BudgetRefused as exc:
            row["admitted"] = False
            row["reason"] = str(exc)
            gate_results.append({"n": row["n"], "target": row["target"], "fits": False,
                                 "reason": str(exc)})
            continue
        row["admitted"] = True
        admitted += Decimal(row["charge_cap_usd"])
        probe.add_plan({
            "run_key": f"plan-{row['n']}", "actor": ACTOR, "bucket": "step_c",
            "worst_case_usd": row["charge_cap_usd"], "actual_usd": None,
            "status": "planned",
        })
        gate_results.append({"n": row["n"], "target": row["target"], "fits": True})

    remaining = ledger.effective_cap - ledger.spent_usd()
    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "price_per_product_usd": str(PRICE),
        "effective_cap_usd": str(ledger.effective_cap),
        "spent_usd": str(ledger.spent_usd()),
        "remaining_usd": str(money(remaining)),
        "step_c_allocation_usd": str(ledger.allocated_for(ACTOR, "step_c")),
        "runs": rows,
        "totals": {
            "runs_proposed": len(rows),
            "runs_admitted": sum(1 for r in rows if r["admitted"]),
            "runs_deferred": sum(1 for r in rows if not r["admitted"]),
            "sum_charge_caps_all_usd": str(money(total)),
            "sum_charge_caps_admitted_usd": str(money(admitted)),
            "sum_expected_cost_all_usd": str(money(sum(
                Decimal(r["expected_cost_usd"]) for r in rows
            ))),
            "fits_step_c_allocation": admitted <= ledger.allocated_for(ACTOR, "step_c"),
        },
        "gate_results": gate_results,
    }
    destination = Path(args.out)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print("CHECKPOINT 2 plan (topapi only, single actor)")
    print("=" * 94)
    print(f"{'#':2} {'':4} {'mode':11} {'target':48} {'items':6} {'expect$':8} {'cap':6}")
    for row in rows:
        mark = "OK" if row["admitted"] else "DEFER"
        print(
            f"{row['n']:<2} {mark:4} {row['mode']:11} {row['target'][:48]:48} "
            f"{row['max_items']:6} {row['expected_cost_usd']:8} {row['charge_cap_usd']:6}"
        )
    print()
    totals = output["totals"]
    print(f"proposed runs                   : {totals['runs_proposed']}")
    print(f"admitted / deferred             : {totals['runs_admitted']} / {totals['runs_deferred']}")
    print(f"sum of ALL charge caps          : ${totals['sum_charge_caps_all_usd']}")
    print(f"sum of ADMITTED charge caps     : ${totals['sum_charge_caps_admitted_usd']}")
    print(f"sum of all expected cost        : ${totals['sum_expected_cost_all_usd']}")
    print(f"Step C allocation               : ${output['step_c_allocation_usd']}")
    print(f"admitted fits the allocation    : {totals['fits_step_c_allocation']}")
    print(f"remaining under the real cap    : ${output['remaining_usd']} "
          f"(cap ${output['effective_cap_usd']}, spent ${output['spent_usd']})")
    deferred = [r for r in rows if not r["admitted"]]
    if deferred:
        print("\ndeferred (not affordable under the current cap):")
        for row in deferred:
            print(f"  #{row['n']} {row['target']:40} cap ${row['charge_cap_usd']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
