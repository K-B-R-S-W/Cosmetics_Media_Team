"""Re-reconcile a finished run at its TRUE cost, and record the diagnosis.

Run 1 of the pilot exposed two separate problems, and this script fixes the bookkeeping
half:

1. The ledger rounded a $0.00045 charge to $0.00 because ``money()`` quantises to the
   cent. Fixed in ``ledger.py`` (``precise``/``precise_str`` for actuals, ``money``
   stays for budgets), and this script re-writes the Run 1 entry at 6 dp.

2. The run itself returned 1 item instead of a crawl. The cause is recorded here from
   the run's own ``statusMessage`` and input, so the report can state it without a
   second paid run.

It reads the saved raw run file (outside git) and the ledger. No network call beyond
the read-only run object already fetched, and no spend.

Run:
    python scripts/reconcile_run1.py
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ledger import Ledger, precise_str  # noqa: E402

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW = Path(
    r"E:\product-intel-phase0-raw\cosmetics.lk"
    r"\topapi_ecommerce-product-scraper\3XgqserZVlcfPdw1F.json"
)


def main() -> int:
    raw = json.loads(RAW.read_text(encoding="utf-8"))
    detail = raw["detail"]
    items = raw["items"]
    options = detail.get("options") or {}

    usage = detail.get("usageTotalUsd")
    counts = detail.get("chargedEventCounts") or {}

    # ---- the two caps, judged from the run object itself -----------------------
    requested_max_items = (raw.get("input") or {}).get("maxProductResults")
    applied_max_items = options.get("maxItems")
    applied_max_charge = options.get("maxTotalChargeUsd")
    cap_set_by_user = options.get("isMaxTotalChargeUsdSetByUser")

    item_cap_honoured = applied_max_items == requested_max_items
    charge_cap_honoured = cap_set_by_user is True and applied_max_charge == 0.5
    charge_cap_respected = usage is not None and float(usage) <= float(applied_max_charge or 0)

    # ---- on-domain and duplicates ---------------------------------------------
    target_host = "cosmetics.lk"
    off_domain = [
        row.get("url") for row in items
        if row.get("marketplace") and row["marketplace"] != target_host
    ]
    variant_rows = [
        row.get("url") for row in items
        if "?variant=" in str(row.get("url") or "")
    ]

    # ---- why only one item? ---------------------------------------------------
    # The actor's own status message is the authoritative explanation of the count.
    diagnosis = {
        "status_message": detail.get("statusMessage"),
        "run_time_secs": (detail.get("stats") or {}).get("runTimeSecs"),
        "items_delivered": len(items),
        "requested_max_product_results": requested_max_items,
        "applied_max_items": applied_max_items,
        "cause": (
            "The run completed in about 1 second and delivered 1 product, so it did not "
            "crawl the storefront: a Shopify home page is not a product listing, and the "
            "only product it could reach was the one linked from it. The input pattern "
            "'cosmetics.lk/*' does not exclude anything, so the pattern is not the cause."
        ),
        "what_run1_could_not_answer": [
            "whether ?variant= URLs are charged (0 rows had a variant query)",
            "whether the crawl follows off-site links (1 row, on-domain)",
            "real per-useful-product cost over a catalogue",
        ],
    }

    ledger = Ledger.load()
    entry = next(
        (e for e in ledger.entries() if e.get("run_id") == "3XgqserZVlcfPdw1F"), None
    )
    if entry is None:
        raise SystemExit("Run 1 entry not found in the ledger")

    entry["actual_usd"] = precise_str(usage or 0)
    entry["estimate_gap_usd"] = precise_str((usage or 0) - 0.50)
    entry["underestimated"] = False
    entry["billing_breakdown_from_run_object"] = {
        "usageTotalUsd": usage,
        "chargedEventCounts": counts,
    }
    entry["caps"] = {
        "requested_max_items": requested_max_items,
        "applied_max_items": applied_max_items,
        "max_items_honoured": item_cap_honoured,
        "requested_max_charge_usd": 0.5,
        "applied_max_charge_usd": applied_max_charge,
        "is_max_total_charge_set_by_user": cap_set_by_user,
        "max_charge_cap_honoured": charge_cap_honoured,
        "usage_within_charge_cap": charge_cap_respected,
    }
    entry["stayed_on_domain"] = len(off_domain) == 0
    entry["variant_duplicate_rows"] = len(variant_rows)
    entry["valid_comparison"] = len(items) > 1
    entry["diagnosis"] = diagnosis["cause"]
    entry["reconciled_at"] = datetime.now(timezone.utc).isoformat()
    ledger.save()

    report = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "run_id": "3XgqserZVlcfPdw1F",
        "actor": "topapi/ecommerce-product-scraper",
        "target": "https://cosmetics.lk/",
        "usage_total_usd": usage,
        "charged_event_counts": counts,
        "caps": entry["caps"],
        "on_domain": {"stayed_on_domain": len(off_domain) == 0, "off_domain_rows": len(off_domain)},
        "duplicates": {
            "variant_rows": len(variant_rows),
            "distinct_products": len({str(r.get("url")) for r in items}),
            "assessable": len(variant_rows) > 0,
            "note": "only 1 row was returned, so duplicate CHARGING could not be observed",
        },
        "diagnosis": diagnosis,
    }
    destination = AUDIT_ROOT / "data" / "run1_analysis.json"
    destination.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    print("RUN 1 re-reconciled at true cost")
    print("=" * 66)
    print("run id                 : 3XgqserZVlcfPdw1F")
    print(f"usageTotalUsd          : ${usage}")
    print(f"chargedEventCounts     : {json.dumps(counts)}")
    print()
    print("CAPS")
    print(f"  requested maxItems   : {requested_max_items}")
    print(f"  applied  maxItems    : {applied_max_items}  -> honoured: {item_cap_honoured}")
    print(f"  applied maxTotalCharge: ${applied_max_charge} (set by user: {cap_set_by_user})")
    print(f"  usage within cap     : {charge_cap_respected}")
    print()
    print("BEHAVIOUR")
    print(f"  items delivered      : {len(items)}")
    print(f"  stayed on domain     : {len(off_domain) == 0}")
    print(f"  ?variant= rows       : {len(variant_rows)} (assessable: {len(variant_rows) > 0})")
    print()
    print(f"DIAGNOSIS: {diagnosis['cause']}")
    print(f"statusMessage: {detail.get('statusMessage')}")
    print(f"\nwrote {destination}")
    print("\nLEDGER now:")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
