"""Record-status partition and KPI formulas from spec sections 4.2 and 6."""

from __future__ import annotations

from datetime import datetime, timezone
from statistics import median
from typing import Any, Iterable

from product_intel.matching import STRICT, accepts_match

EXCLUDED = "excluded"
MATCHED = "matched"
COULD_NOT_VERIFY = "could_not_verify"
NO_COMPARABLE_OFFER = "no_comparable_offer"
RECORD_STATUSES = (EXCLUDED, MATCHED, COULD_NOT_VERIFY, NO_COMPARABLE_OFFER)

STALE_AFTER_DAYS = 7
LOW_SAMPLE = 10


class KpiInvariantError(RuntimeError):
    """The spec's partition or price-position identity did not hold."""


def normalise_trust_mode(value: str | None) -> str:
    """One mode only. Any legacy value (for example 'expanded') reads as strict."""
    return STRICT


def _parse_time(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def is_stale(observed_at: Any, now: datetime | None = None) -> bool:
    moment = _parse_time(observed_at)
    if moment is None:
        return False
    current = now or datetime.now(timezone.utc)
    return (current - moment).days >= STALE_AFTER_DAYS


def _store_has_complete_full(store: dict[str, Any]) -> bool:
    if store.get("has_complete_full_scan") is not None:
        return bool(store.get("has_complete_full_scan"))
    return str(store.get("status") or "").lower() == "complete" and str(
        store.get("scope") or ""
    ).lower() == "full_catalogue"


def all_stores_complete(store_health: Iterable[dict[str, Any]]) -> bool:
    stores = list(store_health)
    return bool(stores) and all(_store_has_complete_full(store) for store in stores)


def record_status(
    own_variant: dict[str, Any],
    matches: Iterable[dict[str, Any]],
    *,
    trust_mode: str,
    store_health: Iterable[dict[str, Any]],
    exclusion_reason: str | None = None,
) -> tuple[str, str | None]:
    """Return (status, cause). Excluded is evaluated first."""
    if exclusion_reason:
        return EXCLUDED, exclusion_reason
    match_list = [match for match in matches if match]
    if any(accepts_match(match) for match in match_list):
        return MATCHED, None

    pending = [match for match in match_list if str(match.get("state") or "") == "pending"]
    if pending:
        if any(str(match.get("reason") or "") == "edition_unverified" for match in pending):
            return COULD_NOT_VERIFY, "edition_unverified"
        return COULD_NOT_VERIFY, "candidate"
    if not all_stores_complete(store_health):
        return COULD_NOT_VERIFY, "store_not_complete"
    return NO_COMPARABLE_OFFER, None


def available_offer(
    offer: dict[str, Any],
    match: dict[str, Any],
    *,
    trust_mode: str,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    """An available comparable offer, or None."""
    if not accepts_match(match):
        return None
    if offer.get("removed_at"):
        return None
    if str(offer.get("stock_state") or "") != "in_stock":
        return None
    price = offer.get("effective_price_lkr")
    try:
        price_value = float(price)
    except (TypeError, ValueError):
        return None
    if price_value <= 0:
        return None
    if str(offer.get("currency") or "LKR").upper() != "LKR":
        return None
    edition = ((match.get("evidence") or {}).get("edition") or {}).get("relation")
    if edition not in ("same", "not_stated"):
        return None
    return {
        "offer": offer,
        "match": match,
        "price_lkr": price_value,
        "stale": is_stale(offer.get("observed_at"), now),
    }


def available_offers_for_record(
    matches: Iterable[dict[str, Any]],
    offers_by_id: dict[str, dict[str, Any]],
    *,
    trust_mode: str,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    available = []
    for match in matches:
        offer = offers_by_id.get(str(match.get("offer_id") or ""))
        if offer is None:
            continue
        candidate = available_offer(offer, match, trust_mode=trust_mode, now=now)
        if candidate:
            available.append(candidate)
    return available


def cheapest_available(
    matches: Iterable[dict[str, Any]],
    offers_by_id: dict[str, dict[str, Any]],
    *,
    trust_mode: str,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    available = available_offers_for_record(
        matches, offers_by_id, trust_mode=trust_mode, now=now
    )
    return min(available, key=lambda item: item["price_lkr"]) if available else None


def price_ratio(our_price: Any, competitor_price: Any) -> float | None:
    try:
        ours = float(our_price)
        theirs = float(competitor_price)
    except (TypeError, ValueError):
        return None
    if ours <= 0 or theirs <= 0:
        return None
    return theirs / ours


def price_position(ratio: float, tolerance: float = 0.02) -> str:
    if ratio < 1 - tolerance:
        return "competitor_cheaper"
    if ratio > 1 + tolerance:
        return "we_cheapest"
    return "tie"


def _pct(count: int, denominator: int) -> float | None:
    return round(count * 100.0 / denominator, 2) if denominator else None


def compute_kpis(
    own_records: Iterable[dict[str, Any]],
    matches_by_own: dict[str, list[dict[str, Any]]],
    offers_by_id: dict[str, dict[str, Any]],
    *,
    trust_mode: str = STRICT,
    store_health: Iterable[dict[str, Any]] = (),
    store_ids: Iterable[str] = (),
    exclusion_reasons: dict[str, str] | None = None,
    tolerance: float = 0.02,
    now: datetime | None = None,
) -> dict[str, Any]:
    mode = normalise_trust_mode(trust_mode)
    reasons = exclusion_reasons or {}
    health = list(store_health)
    health_by_id = {str(row.get("store_id") or ""): row for row in health}
    all_store_rows = [
        health_by_id.get(str(store_id), {"store_id": str(store_id), "has_complete_full_scan": False})
        for store_id in store_ids
    ] or health

    records = list(own_records)
    total = len(records)
    statuses: dict[str, str] = {}
    ratios: list[float] = []
    matched = 0
    could_not_verify = 0
    no_comparable = 0
    excluded = 0
    causes: dict[str, int] = {}
    oldest_observed = None
    stale_offers = 0
    store_ratios: dict[str, list[float]] = {
        str(row.get("store_id") or ""): [] for row in all_store_rows
    }
    verification: dict[str, Any] = {
        "barcode": 0,
        "rule": 0,
        "reviewer": 0,
        "total": 0,
        "byStore": {},
    }
    verified_keys: set[str] = set()

    for record in records:
        variant_id = str(record.get("id") or "")
        matches = matches_by_own.get(variant_id, [])
        for match in matches:
            if not match or not accepts_match(match):
                continue
            key = str(match.get("id") or f"{variant_id}:{match.get('offer_id')}")
            if key in verified_keys:
                continue
            verified_keys.add(key)
            verification["total"] += 1
            reviewer = str(match.get("reviewed_by") or "")
            # A rule decision is identified by its rule, never by reviewed_by:
            # reviewer_id is NOT NULL, so rules store an all-zero sentinel there.
            if str(match.get("confidence") or "") == "barcode_verified":
                verification["barcode"] += 1
            elif match.get("system_rule") or reviewer.startswith("system:rule:"):
                verification["rule"] += 1
            else:
                verification["reviewer"] += 1
            match_store = str(match.get("store_id") or "")
            if match_store:
                verification["byStore"][match_store] = (
                    verification["byStore"].get(match_store, 0) + 1
                )
        status, cause = record_status(
            record,
            matches,
            trust_mode=mode,
            store_health=all_store_rows,
            exclusion_reason=reasons.get(variant_id) or record.get("exclusion_reason"),
        )
        statuses[variant_id] = status
        if status == EXCLUDED:
            excluded += 1
            continue
        if status == COULD_NOT_VERIFY:
            could_not_verify += 1
            causes[cause or "unknown"] = causes.get(cause or "unknown", 0) + 1
            continue
        if status == NO_COMPARABLE_OFFER:
            no_comparable += 1
            continue

        matched += 1
        available = available_offers_for_record(
            matches, offers_by_id, trust_mode=mode, now=now
        )
        if not available:
            continue
        best = min(available, key=lambda item: item["price_lkr"])
        ratio = price_ratio(record.get("effective_price_lkr"), best["price_lkr"])
        if ratio is None:
            continue
        ratios.append(ratio)
        for item in available:
            store_id = str(item["offer"].get("store_id") or "")
            item_ratio = price_ratio(record.get("effective_price_lkr"), item["price_lkr"])
            if item_ratio is not None:
                store_ratios.setdefault(store_id, []).append(item_ratio)
            observed = _parse_time(item["offer"].get("observed_at"))
            if observed and (oldest_observed is None or observed < oldest_observed):
                oldest_observed = observed
            if item["stale"]:
                stale_offers += 1

    eligible = total - excluded
    cheaper = sum(1 for ratio in ratios if price_position(ratio, tolerance) == "competitor_cheaper")
    ties = sum(1 for ratio in ratios if price_position(ratio, tolerance) == "tie")
    we_cheapest = sum(1 for ratio in ratios if price_position(ratio, tolerance) == "we_cheapest")
    a_count = len(ratios)

    bars = []
    for store_id, values in store_ratios.items():
        bars.append(
            {
                "store_id": store_id,
                "available": len(values),
                "competitor_cheaper": sum(
                    1 for ratio in values if price_position(ratio, tolerance) == "competitor_cheaper"
                ),
                "tie": sum(1 for ratio in values if price_position(ratio, tolerance) == "tie"),
                "we_cheapest": sum(
                    1 for ratio in values if price_position(ratio, tolerance) == "we_cheapest"
                ),
                "verified": verification["byStore"].get(store_id, 0),
                "low_sample": 0 < len(values) < LOW_SAMPLE,
                "no_offers": len(values) == 0,
            }
        )
    verification["stores_with_verified"] = sum(
        1 for count in verification["byStore"].values() if count > 0
    )
    verification["stores_total"] = len(all_store_rows)

    result = {
        "trust_mode": mode,
        "tolerance": tolerance,
        "totals": {
            "all_records": total,
            "eligible": eligible,
            "matched": matched,
            "matched_with_available_offer": a_count,
            "matched_none_available": matched - a_count,
            "no_comparable_offer": no_comparable,
            "could_not_verify": could_not_verify,
            "excluded": excluded,
        },
        "matching_coverage": {
            "count": matched,
            "denominator": eligible,
            "pct": _pct(matched, eligible),
        },
        "price_position": {
            "competitor_cheaper": cheaper,
            "tie": ties,
            "we_cheapest": we_cheapest,
            "denominator": a_count,
            "competitor_cheaper_pct": _pct(cheaper, a_count),
            "tie_pct": _pct(ties, a_count),
            "we_cheapest_pct": _pct(we_cheapest, a_count),
        },
        "competitor_price_index": round(median(ratios) * 100, 2) if ratios else None,
        "no_comparable_offer_pct": _pct(no_comparable, eligible),
        "could_not_verify_pct": _pct(could_not_verify, eligible),
        "excluded_pct": _pct(excluded, total),
        "causes": causes,
        "store_bars": bars,
        "verification": verification,
        "stale_offers": stale_offers,
        "oldest_data_age_days": (
            (now or datetime.now(timezone.utc)) - oldest_observed
        ).days if oldest_observed else None,
        "statuses": statuses,
    }

    if cheaper + ties + we_cheapest != a_count:
        raise KpiInvariantError("price-position rows do not add up to A")
    if matched + no_comparable + could_not_verify + excluded != total:
        raise KpiInvariantError("record statuses do not partition all records")
    result["checks"] = {"partition_ok": True, "price_position_ok": True}
    return result
