"""Competitor status: the out-of-stock clock, the new change types and removal dates."""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

from product_intel import events, offer_status, worker
from product_intel.models import ExtractionResult

NOW = datetime(2027, 3, 1, tzinfo=timezone.utc)


def at(days_ago: float) -> str:
    return (NOW - timedelta(days=days_ago)).isoformat()


def offer(**over):
    row = {
        "id": "o1", "store_id": "s1", "external_product_id": "p1", "variant_key": "",
        "stock_state": "in_stock", "effective_price_lkr": 1000, "compare_at_lkr": None,
        "currency": "LKR", "extraction_route": "shopify_feed", "preorder": False,
        "low_stock_left": None, "out_of_stock_since": None, "observed_at": at(7),
        "missing_full_scans": 0, "first_missing_scan_id": None, "removed_at": None, "gone_confirmed_at": None,
    }
    row.update(over)
    return row


def build(previous, new, *, status="complete", scope="full_catalogue", matched=("o1",)):
    return events.build_change_events(
        previous, new, store_id="s1", scan_id="scan", baseline_exists=True, observed_at=at(0), status_offer_ids=matched,
        result=ExtractionResult(store_domain="x.lk", route="shopify_feed", scope=scope, status=status),
    )


def types(built):
    return [event["event_type"] for event in built["events"]]


def test_preorder_is_only_the_stores_own_word():
    assert offer_status.is_preorder("Serum (Pre-Order)")
    assert offer_status.is_preorder("Serum", ["Christmas Preorder 2026"])
    assert not offer_status.is_preorder("Order now: pressed powder", ["New Arrival"])


def test_out_clock_keeps_running_only_without_a_gap():
    out = offer(stock_state="out_of_stock", out_of_stock_since=at(20), observed_at=at(14))
    assert offer_status.out_of_stock_since(out, "out_of_stock", at(0)) == at(20)
    stale = {**out, "observed_at": at(14.1)}
    assert offer_status.out_of_stock_since(stale, "out_of_stock", at(0)) == at(0)


def test_out_clock_clears_on_in_stock_and_unknown():
    out = offer(stock_state="out_of_stock", out_of_stock_since=at(20))
    assert offer_status.out_of_stock_since(out, "in_stock", at(0)) is None
    assert offer_status.out_of_stock_since(out, "unknown", at(0)) is None
    # A run that was interrupted by an unknown read starts again.
    unknown = offer(stock_state="unknown", observed_at=at(1))
    assert offer_status.out_of_stock_since(unknown, "out_of_stock", at(0)) == at(0)


def test_out_30_days_fires_once_on_the_read_that_crosses():
    before = offer(stock_state="out_of_stock", out_of_stock_since=at(31), observed_at=at(7))
    after = {**before, "observed_at": at(0)}
    assert types(build([before], [after])) == ["out_30_days"]
    later = {**after, "observed_at": at(-7)}
    assert types(build([after], [later])) == []


def test_out_30_days_is_not_reported_for_a_preorder():
    before = offer(stock_state="out_of_stock", preorder=True, out_of_stock_since=at(31))
    assert "out_30_days" not in types(build([before], [{**before, "observed_at": at(0)}]))


def test_first_read_with_detection_reports_no_status_change():
    old = offer(preorder=None)
    new = offer(preorder=True, low_stock_left=2, observed_at=at(0))
    assert types(build([old], [new])) == []


def test_preorder_and_low_stock_are_reported_when_they_start():
    new = offer(preorder=True, low_stock_left=5, observed_at=at(0))
    assert types(build([offer()], [new])) == ["preorder_started", "low_stock"]
    assert types(build([new], [{**new, "low_stock_left": 1}])) == []
    assert types(build([offer()], [offer(low_stock_left=6, observed_at=at(0))])) == []


def test_removal_date_is_kept_and_gone_fires_once():
    removed = offer(missing_full_scans=2, removed_at=at(31))
    built = build([removed], [])
    assert types(built) == ["gone_30_days"]
    update = built["missing_updates"][0]
    assert update["removed_at"] == at(31)
    assert update["gone_confirmed_at"] == at(0)
    again = build([{**removed, "gone_confirmed_at": at(0)}], [])
    assert types(again) == []
    assert again["missing_updates"][0]["removed_at"] == at(31)


def test_gone_needs_30_days_and_a_complete_full_scan():
    removed = offer(missing_full_scans=2, removed_at=at(29))
    assert types(build([removed], [])) == []
    old = offer(missing_full_scans=2, removed_at=at(60))
    assert build([old], [], scope="tracked") == {"events": [], "missing_updates": []}
    assert build([old], [], status="partial") == {"events": [], "missing_updates": []}


def test_a_carried_row_keeps_what_the_last_real_read_said():
    stored = offer(
        stock_state="out_of_stock", out_of_stock_since=at(20), removed_at=at(9),
        missing_full_scans=2, title="Serum", source_url="u", carried=True,
    )
    record = worker._offer_db_record(  # noqa: SLF001
        store_id="s1", scan={"id": "n", "scope": "full_catalogue"}, row=stored,
        observed_at=at(0), first_seen_scan_id="f", previous=stored,
    )
    for key in (*worker.CARRIED_COLUMNS, "observed_at"):
        assert record[key] == stored[key], key


def test_limits_match_the_dashboard():
    source = (
        Path(__file__).resolve().parents[2] / "frontend/src/lib/productIntel/offerStatus.js"
    ).read_text(encoding="utf-8")
    for name in ("LONG_OUT_DAYS", "MAX_READ_GAP_DAYS", "LOW_STOCK_LIMIT"):
        found = re.search(rf"export const {name} = (\d+);", source)
        assert found and int(found.group(1)) == getattr(offer_status, name), name


def test_only_a_listing_matched_to_our_products_raises_a_status_event():
    previous = [offer(observed_at=at(7))]
    new = [offer(observed_at=at(0), preorder=True, low_stock_left=2)]
    assert types(build(previous, new)) == ["preorder_started", "low_stock"]
    assert types(build(previous, new, matched=())) == []


def test_an_unmatched_gone_listing_is_still_marked_gone_without_an_event():
    row = offer(removed_at=at(40), missing_full_scans=2, first_missing_scan_id="old")
    built = build([row], [], matched=())
    assert types(built) == []
    assert built["missing_updates"][0]["gone_confirmed_at"] == at(0)


def test_matched_offer_ids_uses_the_screens_rule():
    from product_intel import repository as repo
    from tests.test_product_intel_repository import FakeDb

    def match(offer_id, state, confidence, store="s1"):
        return {"id": offer_id, "offer_id": offer_id, "store_id": store, "state": state, "confidence": confidence}

    db = FakeDb({"product_intel_matches": [
        match("a", "accepted", "confirmed"), match("b", "accepted", "barcode_verified"),
        match("c", "accepted", "name_strong"), match("d", "pending", "confirmed"),
        match("e", "accepted", "confirmed", store="s2"),
    ]})
    assert repo.matched_offer_ids("s1", db=db) == {"a", "b"}


def test_accepted_confidences_match_the_dashboard():
    source = (Path(__file__).parents[2] / "frontend/src/lib/productIntel/kpi.js").read_text(encoding="utf-8")
    found = re.search(r"ACCEPTED_CONFIDENCE = new Set\(\[([^\]]*)\]\)", source).group(1)
    assert set(re.findall(r'"(\w+)"', found)) == set(offer_status.ACCEPTED_CONFIDENCE)
