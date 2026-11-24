"""Rewrite the ledger for Run 16b: the real cap, the manual entry, topapi only.

The cap is no longer a single API number. The FREE plan exposes TWO limits and the
binding one is whatever is left under the smaller:

  * ``monthlyUsageCreditsUsd = 5``  (included free usage - this is the "$5.00" in the
    console sidebar)
  * ``maxMonthlyUsageUsd = 10``     (hard ceiling)

Read live in data/account_limit.json. The ledger stores BOTH and uses the lower.

The manual run is recorded with ``source: "manual"`` because it was run by hand in the
Apify console, not by any script here. It is billed to a DIFFERENT Apify account (its run
id returns 403 to our token), so it does not consume our account's credits - but it is
still Phase 0 spend and is carried in the total, flagged.

Run:
    python scripts/rebuild_ledger.py
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
LEDGER = AUDIT_ROOT / "cost_ledger.json"
ACCOUNT = AUDIT_ROOT / "data" / "account_limit.json"
TOPAI = AUDIT_ROOT / "data" / "topapi_verification.json"

PHASE0_CAP_USD = Decimal("15.00")


def money(value) -> str:
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def main() -> int:
    account = json.loads(ACCOUNT.read_text(encoding="utf-8"))
    topapi = json.loads(TOPAI.read_text(encoding="utf-8"))

    credits = Decimal(str(account["plan"]["monthly_usage_credits_usd"]))
    hard = Decimal(str(account["plan"]["max_monthly_usage_usd"]))
    used = Decimal(str(account["usage_so_far_usd"]))
    binding = min(credits, hard)

    manual_actual = Decimal("0.292")

    ledger = {
        "phase": "Phase 0 — read-only audit + capped actor pilot (Run 16b)",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "branch": "audit/product-intel-phase0",
        "base_sha": "c8b4ad97c53748e5ed2ce9176281b123d1b72ec7",
        "caps": {
            "phase0_brief_cap_usd": str(PHASE0_CAP_USD),
            "account_monthly_usage_credits_usd": str(credits),
            "account_max_monthly_usage_usd": str(hard),
            "account_usage_at_read_usd": str(used),
            "binding_limit_usd": str(binding),
            "binding_reason": (
                "The FREE plan exposes monthlyUsageCreditsUsd (5) and "
                "maxMonthlyUsageUsd (10). Spend may not pass the smaller, so the "
                "effective cap is min(5, 10) = 5. The console sidebar's '$0.29 / $5.00' "
                "is the credit counter, which matches this reading."
            ),
            "phase0_cap_in_force_usd": str(min(PHASE0_CAP_USD, binding)),
            "source": "GET /v2/users/me/limits and /v2/users/me, read in this run "
                      "(data/account_limit.json)",
        },
        "manual_spend_note": (
            "The manual apify/e-commerce-scraping-tool run was executed by hand in the "
            "Apify console and is billed to a DIFFERENT Apify account: GET "
            "/v2/actor-runs/fbqmBoRucwO0eg1DQ returns 403 to our product-intel token, and "
            "our account's monthlyUsageUsd does not include it. It is nevertheless Phase 0 "
            "spend, so it is carried in the total and flagged as manual."
        ),
        "allocations_usd": {
            "step_c_single_actor": "4.00",
            "manual_already_spent": str(manual_actual),
            "reserve": "0.70",
        },
        "allocation_note": (
            "Run 16b restricts Phase 0 to ONE paid actor (topapi). The remaining cap is "
            "$5.00 minus the $0.292 manual run = $4.708. It is split into a $4.00 Step C "
            "budget and a $0.70 reserve for one re-run after fixing an input."
        ),
        "verified_prices": {
            "read_at": topapi["read_at"],
            "tier": topapi["account_tier"],
            "source": "GET /v2/acts/topapi~ecommerce-product-scraper pricingInfos "
                      "(newest entry) resolved against the account tier",
            "actors": {
                "topapi/ecommerce-product-scraper": {
                    "price_per_item_usd": "0.00045",
                    "start_fee_usd": "0",
                    "primary_event": "product",
                    "accepts_max_total_charge": True,
                    "minimal_max_total_charge_usd": None,
                    "item_cap_field": "maxProductResults",
                    "duplicates_charged": False,
                    "other_events": {
                        "residential-proxy-per-product": "0.0076",
                        "unblocker-proxy-per-product": "0.0062",
                    },
                    "note": "The readme states 'no start fee and no fee per listing page' "
                            "and that duplicates are not charged. Residential/unblocker "
                            "surcharges apply only to stores that refuse normal requests "
                            "and MUST NOT be enabled without approval.",
                }
            },
        },
        "entries": [
            {
                "run_key": "manual-cosmetics.lk-20261124T172641",
                "source": "manual",
                "label": "user-run, Apify console",
                "actor": "apify/e-commerce-scraping-tool",
                "store": "cosmetics.lk",
                "input_url": "https://cosmetics.lk/",
                "intended_max_items": 25,
                "run_id": "fbqmBoRucwO0eg1DQ",
                "started_local": "2026-11-24 17:26:41",
                "finished_local": "2026-11-24 17:29:39",
                "runtime": "2m 58s",
                "memory_mbytes": 512,
                "max_charge_set_usd": None,
                "worst_case_usd": "5.00",
                "actual_usd": "0.292",
                "items": 44,
                "status": "reconciled-manual",
                "billing_breakdown_reported": {
                    "push-product": {"count": 44, "unit_usd": "0.006", "usd": "0.264"},
                    "start-actor": {"count": 1, "unit_usd": "0.0001", "usd": "0.0001"},
                    "product-search": {"count": 1, "unit_usd": "0.0005", "usd": "0.0005"},
                    "browser-rendering-per-product": {
                        "count": 45, "unit_usd": "0.0006", "usd": "0.027"
                    },
                    "residential-proxy-per-product": {"count": 0, "usd": "0"},
                    "push-review": {"count": 0, "usd": "0"},
                    "push-seller": {"count": 0, "usd": "0"},
                    "ai-summary": {"count": 0, "usd": "0"},
                    "push-influencer-post": {"count": 0, "usd": "0"},
                    "unblocker-proxy-per-product": {"count": 0, "usd": "0"},
                },
                "billing_breakdown_sum_usd": "0.2916",
                "reported_actual_usd": "0.292",
                "gap_usd": "0.0004",
                "gap_note": "the console rounds the four billed events to $0.292; the "
                            "event arithmetic sums to $0.2916",
                "cost_evidence": {
                    "usage_total_usd_readable": False,
                    "reason": "GET /v2/actor-runs/fbqmBoRucwO0eg1DQ returns HTTP 403 to "
                              "the product-intel token: the run belongs to another Apify "
                              "account, so usageTotalUsd and chargedEventCounts cannot be "
                              "read by us. The figures above are the console's own "
                              "breakdown, supplied by the user.",
                },
                "estimate_gap_usd": "-4.708",
                "underestimated": False,
            }
        ],
    }

    LEDGER.write_text(json.dumps(ledger, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    spent = manual_actual
    cap_in_force = min(PHASE0_CAP_USD, binding)
    print("ledger rebuilt for Run 16b")
    print("=" * 62)
    print(f"brief cap            : ${PHASE0_CAP_USD}")
    print(f"account credits      : ${credits}")
    print(f"account hard ceiling : ${hard}")
    print(f"binding limit        : ${binding}")
    print(f"cap in force         : ${cap_in_force}")
    print(f"manual spend         : ${manual_actual} (different account, flagged)")
    print(f"remaining            : ${money(cap_in_force - spent)}")
    print()
    print(f"wrote {LEDGER}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
