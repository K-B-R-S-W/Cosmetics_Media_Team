"""Step A2.0 — establish the REAL Phase 0 spend ceiling from the API, not a sidebar.

The brief for this run says the console sidebar shows "$0.29 / $5.00" while an earlier
audit read maxMonthlyUsageUsd = 10. Both numbers matter and they mean different things:

  * ``monthlyUsageCreditsUsd`` (5) is the FREE plan's included usage credit;
  * ``maxMonthlyUsageUsd`` (10) is the hard ceiling the account may not exceed.

This script prints both, the live monthly usage, the remaining headroom under each, and
the binding limit (the lower of the two remaining amounts). It also confirms whether the
manually-run actor run belongs to OUR account by asking the API for it with our token.

No secret is printed. Read-only API calls only.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
BACKEND = AUDIT_ROOT.parents[2] / "cosmetics-video-qc" / "backend"
API = "https://api.apify.com/v2"
MANUAL_RUN_ID = "fbqmBoRucwO0eg1DQ"


def token() -> str:
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    value = (os.getenv("APIFY_API_TOKEN_PRODUCT_INTEL_1") or "").strip()
    if not value:
        raise SystemExit("APIFY_API_TOKEN_PRODUCT_INTEL_1 is not set in backend/.env")
    return value


def get(path: str, secret: str) -> tuple[int, dict | None]:
    request = urllib.request.Request(
        f"{API}{path}",
        headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            return response.status, json.loads(response.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        return exc.code, None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return 0, None


def main() -> int:
    secret = token()

    status, payload = get("/users/me/limits", secret)
    if payload is None:
        raise SystemExit(f"could not read /users/me/limits (HTTP {status})")
    limits = payload["data"]["limits"]
    current = payload["data"]["current"]
    cycle = payload["data"]["monthlyUsageCycle"]

    status_me, payload_me = get("/users/me", secret)
    plan = (payload_me or {}).get("data", {}).get("plan", {}) if payload_me else {}
    is_paying = (payload_me or {}).get("data", {}).get("isPaying")

    used = Decimal(str(current.get("monthlyUsageUsd") or 0))
    credits = Decimal(str(plan.get("monthlyUsageCreditsUsd") or 0))
    hard = Decimal(str(limits.get("maxMonthlyUsageUsd") or 0))

    credit_headroom = max(Decimal("0"), credits - used)
    hard_headroom = max(Decimal("0"), hard - used)
    binding = min(credit_headroom, hard_headroom)

    run_status, run_payload = get(f"/actor-runs/{MANUAL_RUN_ID}", secret)
    run_detail = (run_payload or {}).get("data") if run_payload else None

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "plan": {
            "id": plan.get("id"),
            "is_paying": is_paying,
            "monthly_usage_credits_usd": str(credits),
            "max_monthly_usage_usd": str(hard),
        },
        "usage_cycle": cycle,
        "usage_so_far_usd": str(used),
        "headroom": {
            "under_credits_usd": str(credit_headroom),
            "under_hard_ceiling_usd": str(hard_headroom),
            "binding_limit_usd": str(binding),
            "binding_source": (
                "monthly usage credits"
                if credit_headroom <= hard_headroom
                else "maxMonthlyUsageUsd"
            ),
        },
        "manual_run": {
            "run_id": MANUAL_RUN_ID,
            "visible_to_our_token": run_status == 200,
            "http_status": run_status,
            "detail": {
                key: run_detail.get(key)
                for key in (
                    "id", "actId", "status", "startedAt", "finishedAt",
                    "usageTotalUsd", "chargedEventCounts", "defaultDatasetId",
                )
            } if run_detail else None,
        },
    }

    destination = AUDIT_ROOT / "data" / "account_limit.json"
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print("Apify account, read from the API")
    print("=" * 60)
    print(f"plan                     : {plan.get('id')} (isPaying={is_paying})")
    print(f"monthly usage credits    : ${credits}")
    print(f"maxMonthlyUsageUsd       : ${hard}")
    print(f"usage so far this cycle  : ${used}")
    print(f"usage cycle              : {cycle.get('startAt')} -> {cycle.get('endAt')}")
    print()
    print(f"headroom under credits   : ${credit_headroom}")
    print(f"headroom under hard cap  : ${hard_headroom}")
    print(f"BINDING LIMIT            : ${binding} (by {output['headroom']['binding_source']})")
    print()
    print(f"manual run {MANUAL_RUN_ID}: HTTP {run_status} "
          f"-> {'VISIBLE to our token' if run_status == 200 else 'NOT visible to our token'}")
    if run_detail:
        print(f"  usageTotalUsd        : {run_detail.get('usageTotalUsd')}")
        print(f"  chargedEventCounts   : {json.dumps(run_detail.get('chargedEventCounts'))}")
        print(f"  status               : {run_detail.get('status')}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
