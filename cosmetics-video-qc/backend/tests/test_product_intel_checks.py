""""Check price" for one product: no live network, a fake database.

The rules under test: a single read writes only price, stock and observed time;
it never marks anything missing; a failed read keeps the last saved price; the
paid fallback is used only on the same trigger as a scan.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from product_intel import brightdata_fallback as bd
from product_intel import check_reads, checks, repository as repo
from product_intel.flags import suspect_flags
from product_intel.host_cooldowns import MemoryHostCooldownStore
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_db import FakeDb, claim_next_product_intel_check
from tests.product_intel_fake_http import FakeResponse, FakeSession

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "product_intel"
OLD = "2026-12-04T06:00:00+00:00"


@pytest.fixture(autouse=True)
def _no_brightdata(monkeypatch):
    for name in (bd.ENABLED_ENV, bd.HOSTS_ENV, bd.ALL_SHOPIFY_ENV, bd.API_KEY_ENV, bd.DATASET_ENV):
        monkeypatch.delenv(name, raising=False)


def _enable_brightdata(monkeypatch, hosts="shop.lk"):
    monkeypatch.setenv(bd.ENABLED_ENV, "true")
    monkeypatch.setenv(bd.HOSTS_ENV, hosts)
    monkeypatch.setenv(bd.API_KEY_ENV, "bd-test-key")
    monkeypatch.setenv(bd.DATASET_ENV, "ds-test")


def _store(store_id, domain, route, *, is_own=False):
    return {
        "id": store_id,
        "domain": domain,
        "display_name": domain,
        "is_own": is_own,
        "is_enabled": True,
        "extraction_route": route,
        "base_url": f"https://{domain}",
        "feed_origin": None,
    }


def _offer(offer_id, store_id, url, price, *, variant="11", title="Brand Serum 30ml", **extra):
    return {
        "id": offer_id,
        "store_id": store_id,
        "external_product_id": variant,
        "external_variant_id": variant,
        "variant_key": variant,
        "title": title,
        "brand_key": "brand",
        "source_url": url,
        "size_value": 30,
        "size_unit": "ml",
        "stock_state": "in_stock",
        "currency": "LKR",
        "price_lkr": price,
        "compare_at_lkr": None,
        "effective_price_lkr": price,
        "extraction_route": "shopify_feed",
        "observed_at": OLD,
        "missing_full_scans": 0,
        "removed_at": None,
        **extra,
    }


def _db():
    stores = [
        _store("own", "ours.myshopify.com", "shopify_feed_country_lk", is_own=True),
        _store("s-shop", "shop.lk", "shopify_feed"),
        _store("s-woo", "woo.lk", "woo_store_api"),
        _store("s-custom", "watsans.lk", "custom_jsonld"),
        _store("s-none", "unmatched.lk", "shopify_feed"),
    ]
    offers = [
        _offer("o-shop", "s-shop", "https://shop.lk/products/serum", 1000),
        # A Woo scan stores the regular price as compare_at even with no discount.
        _offer("o-woo", "s-woo", "https://woo.lk/product/serum/", 2000, variant="77",
               compare_at_lkr=2000),
        _offer(
            "o-custom",
            "s-custom",
            "https://watsans.lk/product-details/elvive",
            4000,
            variant="",
        ),
        # Another product's listing on the same store: must never be touched.
        _offer("o-other", "s-shop", "https://shop.lk/products/other", 500, variant="99"),
        _offer("o-rejected", "s-shop", "https://shop.lk/products/rejected", 600, variant="55"),
    ]
    matches = [
        {"id": "m-shop", "own_variant_id": "v1", "store_id": "s-shop", "offer_id": "o-shop",
         "state": "accepted", "confidence": "barcode_verified"},
        {"id": "m-woo", "own_variant_id": "v1", "store_id": "s-woo", "offer_id": "o-woo",
         "state": "pending", "confidence": "name_strong"},
        {"id": "m-custom", "own_variant_id": "v1", "store_id": "s-custom", "offer_id": "o-custom",
         "state": "accepted", "confidence": "confirmed"},
        {"id": "m-rejected", "own_variant_id": "v1", "store_id": "s-shop", "offer_id": "o-rejected",
         "state": "rejected", "confidence": "name_strong", "reviewed_by": "person"},
    ]
    db = FakeDb(
        {
            "product_intel_stores": stores,
            "product_intel_own_products": [
                {"id": "p1", "store_id": "own", "handle": "our-serum", "title": "Brand Serum 30ml",
                 "source_url": "https://cosmetics.lk/products/our-serum"}
            ],
            "product_intel_own_variants": [
                {"id": "v1", "own_product_id": "p1", "external_variant_id": "1", "title": "Brand Serum 30ml",
                 "size_value": 30, "size_unit": "ml", "size_text": "30ml", "price_lkr": 1100,
                 "compare_at_lkr": None, "effective_price_lkr": 1100, "stock_state": "in_stock",
                 "observed_at": OLD}
            ],
            "product_intel_offers": offers,
            "product_intel_matches": matches,
            "product_intel_checks": [
                {"id": "c1", "own_product_id": "p1", "status": "queued", "stores": []}
            ],
            "product_intel_data_epoch": [{"id": 1, "epoch": 5}],
        }
    )
    db.rpc_handlers[repo.CLAIM_CHECK_RPC] = claim_next_product_intel_check
    return db


def _js(variant_id, cents, available=True):
    return json.dumps(
        {"id": 1, "variants": [{"id": variant_id, "price": cents, "compare_at_price": None,
                                "available": available}]}
    ).encode()


def _woo(price="210000", currency="LKR"):
    return json.dumps(
        {"id": 77, "name": "Brand Serum 30ml", "is_in_stock": True,
         "prices": {"price": price, "regular_price": price, "sale_price": price,
                    "currency_code": currency, "currency_minor_unit": 2}}
    ).encode()


def _routes(**overrides):
    pages = {
        "ours.myshopify.com/products/our-serum.js": (200, _js(1, 110000)),
        "shop.lk/products/serum.js": (200, _js(11, 90000)),
        "woo.lk/wp-json/wc/store/v1/products/77": (200, _woo()),
        "watsans.lk/product-details/elvive": (200, (FIXTURES / "watsans_page.html").read_bytes()),
    }
    pages.update(overrides)

    def route(url):
        if url.endswith("/robots.txt"):
            return (404, b"")
        for fragment, response in pages.items():
            if fragment in url:
                return response
        raise AssertionError(f"unexpected request: {url}")

    return route


class PaidSession:
    """The Bright Data endpoint: records every POST and answers with page_html."""

    def __init__(self, page_html):
        self.page_html = page_html
        self.posts = []

    def post(self, url, **kwargs):
        self.posts.append(kwargs["json"]["input"][0])
        record = [{"page_html": self.page_html}]
        return type("R", (), {"status_code": 200, "text": json.dumps(record)})()


def _run(db, route, paid=None):
    sessions = []

    def reader(entry, store, previous, product, *, db, stop_check):
        session = FakeSession(route)
        sessions.append(session)
        now = [0.0]
        client = PoliteHttp(
            session=session,
            sleep=lambda seconds: now.__setitem__(0, now[0] + seconds),
            clock=lambda: now[0],
            jitter=lambda: 0.0,
            min_interval_sec=0,
            rate_limit_budget_sec=checks.RATE_LIMIT_WAIT_SEC,
            host_cooldowns=MemoryHostCooldownStore(),
            stop_check=stop_check,
        )
        return checks.read_one_store(
            entry, store, previous, product, db=db, stop_check=stop_check, client=client,
            transport_options={"session": paid, "sleep": lambda _s: None},
        )

    assert db.tables["product_intel_checks"][0]["status"] == "queued"
    check = repo.claim_next_check("w", db=db)
    checks.run_check(check, db=db, db_factory=lambda: db, reader=reader)
    result = db.tables["product_intel_checks"][0]
    calls = [url for session in sessions for url in session.calls]
    return result, calls


def _entry(result, domain):
    return next(item for item in result["stores"] if item["domain"] == domain)


def _row(db, table, row_id):
    return next(row for row in db.tables[table] if row["id"] == row_id)


def _budget(db, *, allowed=True, used=1):
    reserved = []

    def reserve(_db, params):
        reserved.append(params)
        return [{"allowed": allowed, "used": used}]

    db.rpc_handlers[repo.RESERVE_BRIGHTDATA_RPC] = reserve
    return reserved


# ------------------------------------------------------------------ the check ----


def test_a_check_reads_only_the_saved_links_and_writes_price_stock_and_time():
    db = _db()
    untouched = copy.deepcopy([_row(db, "product_intel_offers", i) for i in ("o-other", "o-rejected")])
    matches = copy.deepcopy(db.tables["product_intel_matches"])

    result, calls = _run(db, _routes())

    assert result["status"] == "complete"
    assert result["changed"] is True
    assert all("other" not in url and "rejected" not in url for url in calls)
    assert any("our-serum.js?country=LK" in url for url in calls)
    assert _entry(result, "unmatched.lk")["status"] == "not_matched"

    shop = _row(db, "product_intel_offers", "o-shop")
    assert shop["effective_price_lkr"] == 900.0  # 90000 cents
    assert shop["observed_at"] != OLD
    assert shop["title"] == "Brand Serum 30ml"
    assert _row(db, "product_intel_offers", "o-woo")["effective_price_lkr"] == 2100.0
    assert _row(db, "product_intel_offers", "o-custom")["effective_price_lkr"] == 4800.0

    # A single read does not remove or age anything else.
    assert [_row(db, "product_intel_offers", i) for i in ("o-other", "o-rejected")] == untouched
    assert db.tables["product_intel_matches"] == matches
    events = db.tables["product_intel_events"]
    assert {event["event_type"] for event in events} == {"price_decrease", "price_increase"}
    assert all(event["scan_id"] is None and event["check_id"] == "c1" for event in events)
    for table in ("product_intel_scans", "product_intel_store_scans", "product_intel_feed_checkpoints"):
        assert not db.tables.get(table)
    assert db.tables["product_intel_data_epoch"][0]["epoch"] == 6  # once, not per store


def test_an_unchanged_price_writes_no_event_and_does_not_bump_the_epoch():
    db = _db()
    result, _ = _run(
        db,
        _routes(**{
            "shop.lk/products/serum.js": (200, _js(11, 100000)),
            "woo.lk/wp-json/wc/store/v1/products/77": (200, _woo("200000")),
            "watsans.lk/product-details/elvive": (404, b""),
        }),
    )
    assert result["changed"] is False
    assert not db.tables.get("product_intel_events")
    assert db.tables["product_intel_data_epoch"][0]["epoch"] == 5


def test_one_store_failing_and_one_404_leave_the_saved_prices():
    db = _db()
    result, _ = _run(
        db,
        _routes(**{
            "shop.lk/products/serum.js": (500, b""),
            "woo.lk/wp-json/wc/store/v1/products/77": (404, b""),
        }),
    )
    assert result["status"] == "partial"
    assert _entry(result, "shop.lk")["status"] == "failed"
    assert _entry(result, "woo.lk")["status"] == "listing_gone"
    assert _entry(result, "watsans.lk")["status"] == "price_read"
    listing = _entry(result, "shop.lk")["listings"][0]
    assert (listing["price_lkr"], listing["observed_at"]) == (1000.0, OLD)
    for offer_id in ("o-shop", "o-woo"):
        offer = _row(db, "product_intel_offers", offer_id)
        assert offer["observed_at"] == OLD
        assert offer["removed_at"] is None and offer["missing_full_scans"] == 0


@pytest.mark.parametrize("cents", [310, 300000])
def test_a_price_far_from_the_saved_one_is_not_written(cents):
    db = _db()
    result, _ = _run(db, _routes(**{"shop.lk/products/serum.js": (200, _js(11, cents))}))
    assert _entry(result, "shop.lk")["status"] == "unverified_currency"
    assert _row(db, "product_intel_offers", "o-shop")["effective_price_lkr"] == 1000
    assert _row(db, "product_intel_offers", "o-shop")["observed_at"] == OLD


def test_a_woo_lkr_price_has_no_ratio_guard_and_other_currencies_fail():
    db = _db()
    result, _ = _run(db, _routes(**{"woo.lk/wp-json/wc/store/v1/products/77": (200, _woo("900000"))}))
    assert _row(db, "product_intel_offers", "o-woo")["effective_price_lkr"] == 9000.0

    db = _db()
    result, _ = _run(db, _routes(**{"woo.lk/wp-json/wc/store/v1/products/77": (200, _woo(currency="USD"))}))
    assert _entry(result, "woo.lk")["status"] == "failed"
    assert _row(db, "product_intel_offers", "o-woo")["effective_price_lkr"] == 2000


# ------------------------------------------------------------------- fallback ----


def _limited():
    return FakeResponse(status_code=429, body=b"", headers={"retry-after": "1"})


def test_429_twice_falls_back_to_bright_data(monkeypatch):
    _enable_brightdata(monkeypatch)
    db = _db()
    reserved = _budget(db)
    paid = PaidSession(_js(11, 95000).decode())

    result, calls = _run(db, _routes(**{"shop.lk/products/serum.js": _limited()}), paid)

    assert len([url for url in calls if "shop.lk/products/serum.js" in url]) == 2
    assert len(paid.posts) == len(reserved) == 1
    assert paid.posts[0]["country"] == "LK"
    listing = _entry(result, "shop.lk")["listings"][0]
    assert (listing["status"], listing["method"]) == ("price_read", bd.METHOD_BRIGHTDATA)
    assert _row(db, "product_intel_offers", "o-shop")["effective_price_lkr"] == 950.0
    # The audit row has no scan_id, so it cannot push the next scan onto the paid path.
    assert db.tables["product_intel_brightdata_requests"][0]["scan_id"] is None
    assert repo.brightdata_used_recently("s-shop", since_iso=OLD, db=db) is False


def test_429_without_the_fallback_is_blocked_with_the_wait(monkeypatch):
    db = _db()
    result, _ = _run(db, _routes(**{"shop.lk/products/serum.js": _limited()}))
    listing = _entry(result, "shop.lk")["listings"][0]
    assert (listing["status"], listing["retry_after_sec"]) == ("blocked", 1.0)


def test_a_spent_budget_sends_no_paid_request(monkeypatch):
    _enable_brightdata(monkeypatch)
    db = _db()
    _budget(db, allowed=False, used=4000)
    paid = PaidSession("{}")
    result, _ = _run(db, _routes(**{"shop.lk/products/serum.js": _limited()}), paid)
    assert paid.posts == []
    assert _entry(result, "shop.lk")["status"] == "blocked"
    assert _row(db, "product_intel_offers", "o-shop")["observed_at"] == OLD


@pytest.mark.parametrize("body", ["<html>busy</html>", "{}", '{"variants": []}',
                                  '{"variants": [{"id": 11, "price": "900.00"}]}'])
def test_a_bad_bright_data_body_is_a_failed_read_not_gone(monkeypatch, body):
    _enable_brightdata(monkeypatch)
    db = _db()
    _budget(db)
    paid = PaidSession(body)
    result, _ = _run(db, _routes(**{"shop.lk/products/serum.js": _limited()}), paid)
    assert len(paid.posts) == 1  # never retried
    assert _entry(result, "shop.lk")["status"] == "failed"
    assert _row(db, "product_intel_offers", "o-shop")["effective_price_lkr"] == 1000


def test_all_shopify_does_not_open_the_paid_path_for_woo(monkeypatch):
    _enable_brightdata(monkeypatch, hosts="shop.lk")
    monkeypatch.setenv(bd.ALL_SHOPIFY_ENV, "true")
    db = _db()
    reserved = _budget(db)
    paid = PaidSession("{}")
    result, _ = _run(db, _routes(**{"woo.lk/wp-json/wc/store/v1/products/77": _limited()}), paid)
    assert paid.posts == [] and reserved == []
    assert _entry(result, "woo.lk")["status"] == "blocked"


def test_robots_disallow_is_never_bypassed(monkeypatch):
    _enable_brightdata(monkeypatch)
    db = _db()
    _budget(db)
    paid = PaidSession(_js(11, 90000).decode())
    routes = _routes()

    def route(url):
        if url == "https://shop.lk/robots.txt":
            return (200, b"User-agent: *\nDisallow: /products/\n")
        return routes(url)

    result, calls = _run(db, route, paid)
    assert paid.posts == []
    assert not any("shop.lk/products" in url for url in calls)
    assert _entry(result, "shop.lk")["status"] == "failed"


def test_nothing_new_is_requested_after_the_deadline():
    db = _db()
    check = repo.claim_next_check("w", db=db)

    def reader(entry, store, previous, product, *, db, stop_check):
        client = PoliteHttp(session=FakeSession({}), stop_check=stop_check)
        return checks.read_one_store(
            entry, store, previous, product, db=db, stop_check=stop_check, client=client
        )

    assert checks.run_check(
        check, db=db, db_factory=lambda: db, reader=reader, deadline_sec=0
    ) == "failed"
    assert _row(db, "product_intel_offers", "o-shop")["observed_at"] == OLD


def test_a_stale_running_check_is_closed():
    db = _db()
    db.tables["product_intel_checks"][0].update(status="running", heartbeat_at=OLD)
    assert checks.process_next_check("w", db=db) is False
    assert db.tables["product_intel_checks"][0]["status"] == "failed"


# ----------------------------------------------------------------- validators ----


def test_each_body_type_has_a_validator():
    assert check_reads.decode_product_js(_js(1, 100).decode())
    assert check_reads.decode_search_json('{"resources":{"results":{"products":[]}}}') == []
    assert check_reads.decode_woo_item(_woo().decode())
    for bad in ("", "<html></html>", "[]", "{}"):
        assert check_reads.decode_product_js(bad) is None
        assert check_reads.decode_search_json(bad) is None
        assert check_reads.decode_woo_item(bad) is None


# ---------------------------------------------------------------------- flags ----


@pytest.mark.parametrize(
    ("ours", "theirs", "code"),
    [
        ("OGX Brazilian Keratin Smooth Shampoo 385ml",
         "OGX Brazilian Keratin Smooth Shampoo & Conditioner 385ml", "bundle"),
        ("Dr. Rashel Sun Cream SPF75 80g", "Dr. Rashel Sun Cream SPF75 60g", "size"),
        ("The Ordinary Alpha Arbutin 2% + HA 30ml",
         "The Ordinary Alpha Arbutin 2% + HA 30ml (Old Version)", "old_version"),
        ("The Ordinary Retinol 1% In Squalane 30ml",
         "The Ordinary Retinol 1% In Squalane 30ml Ex2027/05", "expiry"),
        ("The Ordinary Retinol 0.5% In Squalane 30ml",
         "The Ordinary Retinol 1% In Squalane 30ml", "strength"),
        ("COSRX Snail Essence 96ml", "COSRX Snail Essence 96ml Twin Pack", "bundle"),
        ("COSRX Snail Essence 96ml", "COSRX Snail Essence 2 x 96ml", "bundle"),
        ("COSRX Snail Essence 96ml", "COSRX Snail Essence 96ml (Pack of 2)", "bundle"),
    ],
)
def test_suspect_matches_are_flagged(ours, theirs, code):
    flags = suspect_flags({"title": ours}, {"title": theirs})
    assert code in {flag["code"] for flag in flags}


def test_the_same_listing_has_no_flags():
    title = "The Ordinary Retinol 1% In Squalane 30ml"
    assert suspect_flags({"title": title}, {"title": title}) == []
    assert suspect_flags({"title": "COSRX Snail Extract 100ml"},
                         {"title": "COSRX Snail Extract 100ml"}) == []


# --------------------------------------------------------------------- runner ----


def test_the_shared_worker_sees_a_queued_check_and_tolerates_a_missing_table():
    from worker.runner import WorkerService

    service = WorkerService(persist=False)
    assert service._product_intel_check_queued(_db()) is True
    assert service._product_intel_has_work(_db()) is True

    class NoTable:
        def table(self, _name):
            raise RuntimeError("relation does not exist")

    assert service._product_intel_check_queued(NoTable()) is False
    assert service._run_product_intel_check(NoTable()) is False
