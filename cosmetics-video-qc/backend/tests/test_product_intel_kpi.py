from __future__ import annotations

from datetime import datetime, timedelta, timezone

from product_intel.kpi import (
    COULD_NOT_VERIFY,
    EXCLUDED,
    MATCHED,
    NO_COMPARABLE_OFFER,
    available_offer,
    compute_kpis,
    is_stale,
    price_position,
    price_ratio,
    record_status,
)
from product_intel.matching import STRICT


def _health(*store_ids):
    return [
        {"store_id": store_id, "status": "complete", "scope": "full_catalogue"}
        for store_id in store_ids
    ]


def _match(
    match_id,
    own_id,
    offer_id,
    *,
    store_id="s1",
    state="accepted",
    confidence="barcode_verified",
    reason="barcode",
    edition="same",
):
    return {
        "id": match_id,
        "own_variant_id": own_id,
        "store_id": store_id,
        "offer_id": offer_id,
        "state": state,
        "confidence": confidence,
        "reason": reason,
        "evidence": {"edition": {"relation": edition}},
    }


def _offer(
    offer_id,
    store_id,
    price,
    *,
    stock="in_stock",
    currency="LKR",
    observed_at=None,
    edition="same",
):
    return {
        "id": offer_id,
        "store_id": store_id,
        "effective_price_lkr": price,
        "stock_state": stock,
        "currency": currency,
        "observed_at": observed_at or datetime.now(timezone.utc).isoformat(),
    }


def _records():
    return [
        {"id": "own-1", "effective_price_lkr": 1000},
        {"id": "own-2", "effective_price_lkr": 1000},
        {"id": "own-3", "effective_price_lkr": 1000},
        {"id": "own-4", "effective_price_lkr": 1000},
        {"id": "own-5", "effective_price_lkr": 1000},
        {"id": "own-6", "effective_price_lkr": 1000},
    ]


def _scenario(now=None):
    now = now or datetime.now(timezone.utc)
    old = (now - timedelta(days=8)).isoformat()
    offers = {
        "o1": _offer("o1", "s1", 900, observed_at=old),
        "o1-oos": _offer("o1-oos", "s1", 800, stock="out_of_stock"),
        "o2": _offer("o2", "s2", 1020),
        "o2-usd": _offer("o2-usd", "s2", 900, currency="USD"),
        "o3": _offer("o3", "s1", 1300),
        "o6": _offer("o6", "s1", 900),
    }
    matches = {
        "own-1": [
            _match("m1", "own-1", "o1"),
            _match(
                "m1-conflict",
                "own-1",
                "o1-oos",
                state="pending",
                confidence="barcode_conflict",
                reason="barcode_conflict",
            ),
            _match("m1-oos", "own-1", "o1-oos"),
        ],
        "own-2": [
            _match("m2", "own-2", "o2", store_id="s2"),
            _match("m2-usd", "own-2", "o2-usd", store_id="s2"),
        ],
        "own-3": [
            _match(
                "m3",
                "own-3",
                "o3",
                state="pending",
                confidence="name_strong",
                reason="strong_name",
                edition="not_stated",
            )
        ],
        "own-4": [],
        "own-5": [],
        "own-6": [
            _match(
                "m6",
                "own-6",
                "o6",
                state="pending",
                confidence="barcode_verified",
                reason="edition_unverified",
                edition="unverified",
            )
        ],
    }
    return offers, matches, now


def test_record_status_excluded_first_then_matched_even_when_all_offers_are_out_of_stock():
    health = _health("s1", "s2")
    assert record_status({"id": "x"}, [], trust_mode=STRICT, store_health=health, exclusion_reason="Bundle") == (
        EXCLUDED,
        "Bundle",
    )
    oos_match = _match("m", "x", "o", state="accepted", confidence="barcode_verified")
    assert record_status(
        {"id": "x"},
        [oos_match],
        trust_mode=STRICT,
        store_health=health,
    )[0] == MATCHED


def test_record_status_candidate_and_store_causes():
    health = _health("s1")
    pending = _match(
        "m", "x", "o", state="pending", confidence="name_strong", reason="strong_name"
    )
    assert record_status({"id": "x"}, [pending], trust_mode=STRICT, store_health=health) == (
        COULD_NOT_VERIFY,
        "candidate",
    )
    assert record_status(
        {"id": "x"},
        [],
        trust_mode=STRICT,
        store_health=[{"store_id": "s1", "status": "partial", "scope": "full_catalogue"}],
    ) == (COULD_NOT_VERIFY, "store_not_complete")
    assert record_status(
        {"id": "x"},
        [],
        trust_mode=STRICT,
        store_health=health,
    ) == (NO_COMPARABLE_OFFER, None)


def test_available_offer_filters_stock_currency_edition_and_zero_price():
    now = datetime.now(timezone.utc)
    good = _offer("o", "s1", 900, observed_at=now.isoformat())
    match = _match("m", "x", "o")
    assert available_offer(good, match, trust_mode=STRICT, now=now) is not None
    assert available_offer({**good, "stock_state": "out_of_stock"}, match, trust_mode=STRICT, now=now) is None
    assert available_offer({**good, "currency": "USD"}, match, trust_mode=STRICT, now=now) is None
    assert available_offer({**good, "effective_price_lkr": 0}, match, trust_mode=STRICT, now=now) is None
    unverified = _match("m", "x", "o", edition="unverified")
    assert available_offer(good, unverified, trust_mode=STRICT, now=now) is None


def test_stale_offer_is_included_with_a_stale_badge():
    old = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat()
    offer = _offer("o", "s1", 900, observed_at=old)
    match = _match("m", "x", "o")
    available = available_offer(offer, match, trust_mode=STRICT)
    assert available is not None
    assert available["stale"] is True
    assert is_stale(old) is True


def test_price_ratio_and_tolerance_boundaries():
    assert price_ratio(1000, 900) == 0.9
    assert price_ratio(0, 900) is None
    assert price_position(0.979) == "competitor_cheaper"
    assert price_position(0.98) == "tie"
    assert price_position(1.02) == "tie"
    assert price_position(1.021) == "we_cheapest"


def test_strict_kpis_partition_and_price_position_identities():
    offers, matches, now = _scenario()
    result = compute_kpis(
        _records(),
        matches,
        offers,
        trust_mode=STRICT,
        store_health=_health("s1", "s2"),
        store_ids=["s1", "s2"],
        exclusion_reasons={"own-5": "Bundle SKU"},
        now=now,
    )
    totals = result["totals"]
    assert totals["all_records"] == 6
    assert totals["excluded"] == 1
    assert totals["eligible"] == 5
    assert totals["matched"] == 2
    assert totals["matched_with_available_offer"] == 2
    assert totals["matched_none_available"] == 0
    assert totals["no_comparable_offer"] == 1
    assert totals["could_not_verify"] == 2
    assert totals["matched"] + totals["no_comparable_offer"] + totals["could_not_verify"] + totals["excluded"] == 6
    assert result["price_position"]["competitor_cheaper"] == 1
    assert result["price_position"]["tie"] == 1
    assert result["price_position"]["we_cheapest"] == 0
    assert result["price_position"]["denominator"] == 2
    assert result["matching_coverage"]["pct"] == 40.0
    assert result["causes"] == {"candidate": 1, "edition_unverified": 1}
    assert result["stale_offers"] >= 1
    assert result["oldest_data_age_days"] >= 7
    assert result["checks"]["partition_ok"] is True
    assert result["checks"]["price_position_ok"] is True


def test_expanded_is_gone_and_only_verified_rows_count():
    """There is one mode: the old expanded-only rows must never contribute."""
    offers, matches, now = _scenario()
    result = compute_kpis(
        _records(),
        matches,
        offers,
        trust_mode="expanded",
        store_health=_health("s1", "s2"),
        store_ids=["s1", "s2"],
        exclusion_reasons={"own-5": "Bundle SKU"},
        now=now,
    )
    totals = result["totals"]
    assert result["trust_mode"] == "strict"
    assert totals["matched"] == 2
    assert totals["matched_with_available_offer"] == 2
    assert totals["could_not_verify"] == 2
    assert totals["no_comparable_offer"] == 1
    assert totals["excluded"] == 1
    assert result["statuses"]["own-3"] == COULD_NOT_VERIFY
    assert result["statuses"]["own-6"] == COULD_NOT_VERIFY


def test_verification_breakdown_counts_barcode_rule_and_reviewer_separately():
    offers, matches, now = _scenario()
    matches["own-2"].append(
        _match(
            "m2-rule",
            "own-2",
            "o2",
            store_id="s2",
            confidence="confirmed",
            reason="barcode",
        )
        | {"reviewed_by": "system:rule:name_confirmed"}
    )
    result = compute_kpis(
        _records(),
        matches,
        offers,
        trust_mode=STRICT,
        store_health=_health("s1", "s2"),
        store_ids=["s1", "s2"],
        exclusion_reasons={"own-5": "Bundle SKU"},
        now=now,
    )
    verification = result["verification"]
    assert verification["total"] == 5
    assert verification["barcode"] == 4
    assert verification["rule"] == 1
    assert verification["reviewer"] == 0
    assert verification["stores_with_verified"] == 2
    assert verification["stores_total"] == 2


def test_store_bars_use_each_store_denominator_and_flag_low_samples():
    offers, matches, now = _scenario()
    result = compute_kpis(
        _records(),
        matches,
        offers,
        trust_mode=STRICT,
        store_health=_health("s1", "s2"),
        store_ids=["s1", "s2"],
        exclusion_reasons={"own-5": "Bundle SKU"},
        now=now,
    )
    bars = {row["store_id"]: row for row in result["store_bars"]}
    assert bars["s1"]["available"] == 1
    assert bars["s1"]["competitor_cheaper"] == 1
    assert bars["s1"]["we_cheapest"] == 0
    assert bars["s1"]["low_sample"] is True
    assert bars["s2"]["available"] == 1
    assert bars["s2"]["tie"] == 1
    assert bars["s2"]["low_sample"] is True
    assert bars["s1"]["verified"] == 2
    assert bars["s2"]["verified"] == 2
