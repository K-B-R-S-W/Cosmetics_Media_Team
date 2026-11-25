"""Paid-fallback guard. Default cap is US$0 and no paid call is made."""

from __future__ import annotations

import os
from typing import Any

from product_intel import repository as repo

CAP_KEY = "product_intel_apify_cap_usd"
DEFAULT_CAP_USD = 0.0


def _float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def cap_usd(db: Any = None) -> float:
    env = os.getenv("PRODUCT_INTEL_APIFY_CAP_USD")
    if env is not None and str(env).strip():
        return max(0.0, _float(env, DEFAULT_CAP_USD))
    try:
        rows = repo._data(  # noqa: SLF001 - one read-only settings lookup
            repo._client(db).table("settings").select("value").eq("key", CAP_KEY).limit(1).execute()
        )
        if rows:
            value = rows[0].get("value")
            if isinstance(value, dict):
                value = value.get("usd")
            return max(0.0, _float(value, DEFAULT_CAP_USD))
    except Exception:  # noqa: BLE001 - a missing settings row is the default cap
        return DEFAULT_CAP_USD
    return DEFAULT_CAP_USD


def spent_usd(db: Any = None) -> float:
    return repo.spend_since("1970-01-01T00:00:00+00:00", db=db)


def request_paid_call(
    *,
    scan_id: str | None,
    store_id: str | None,
    estimated_usd: float,
    db: Any = None,
) -> dict[str, Any] | None:
    """Return the started ledger row, or None after recording a refusal."""
    estimate = max(0.0, float(estimated_usd or 0))
    hard_cap = cap_usd(db=db)
    already = spent_usd(db=db)
    if estimate <= 0 or hard_cap <= 0 or already + estimate > hard_cap:
        row = repo.record_spend(
            {
                "scan_id": scan_id,
                "store_id": store_id,
                "estimated_usd": estimate,
                "status": "refused",
                "reason": f"cap US${hard_cap:.2f}; spent US${already:.2f}; requested US${estimate:.2f}",
            },
            db=db,
        )
        return {"allowed": False, "ledger": row, "cap_usd": hard_cap, "spent_usd": already}
    row = repo.record_spend(
        {
            "scan_id": scan_id,
            "store_id": store_id,
            "estimated_usd": estimate,
            "status": "started",
        },
        db=db,
    )
    return {"allowed": True, "ledger": row, "cap_usd": hard_cap, "spent_usd": already}
