""""Search stores": no live network, a fake database.

The rules under test: search writes suggestions only; no scan accepts or removes
them; a decided one never returns; an accepted listing survives the next full
scan unchanged; the paid fallback and its per-search cap behave like a check.
"""

from __future__ import annotations

import copy
import json
import uuid

import pytest

from product_intel import brightdata_fallback as bd
from product_intel import checks, matching, new_product, repository as repo, search
from product_intel.extract import shopify
from product_intel.host_cooldowns import MemoryHostCooldownStore
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.polite_http import PoliteHttp
from product_intel.worker import handle_result
from tests.product_intel_fake_db import FakeDb
from tests.product_intel_fake_http import FakeResponse, FakeSession

OURS = "COSRX Advanced Snail 96 Mucin Essence 96ml"
BARCODE = "4006381333931"


@pytest.fixture(autouse=True)
def _no_brightdata(monkeypatch):
    for name in (bd.ENABLED_ENV, bd.HOSTS_ENV, bd.ALL_SHOPIFY_ENV, bd.API_KEY_ENV, bd.DATASET_ENV):
        monkeypatch.delenv(name, raising=False)


def _enable_brightdata(monkeypatch, hosts):
    monkeypatch.setenv(bd.ENABLED_ENV, "true")
    monkeypatch.setenv(bd.HOSTS_ENV, hosts)
    monkeypatch.setenv(bd.API_KEY_ENV, "bd-test-key")
    monkeypatch.setenv(bd.DATASET_ENV, "ds-test")


def _store(store_id, domain, route="shopify_feed", *, is_own=False):
    return {
        "id": store_id, "domain": domain, "display_name": domain, "is_own": is_own,
        "is_enabled": True, "extraction_route": route, "base_url": f"https://{domain}",
        "feed_origin": None,
    }


def _db(*stores):
    db = FakeDb(
        {
            "product_intel_stores": [
                _store("own", "ours.lk", is_own=True),
                *(stores or [_store("s-shop", "shop.lk")]),
            ],
            "product_intel_own_products": [
                {"id": "p1", "store_id": "own", "handle": "snail", "title": OURS,
                 "brand_key": "cosrx", "source_url": "https://ours.lk/products/snail"}
            ],
            "product_intel_own_variants": [
                {"id": "v1", "own_product_id": "p1", "external_variant_id": "1", "title": OURS,
                 "brand_key": "cosrx", "gtin": BARCODE, "size_value": 96, "size_unit": "ml",
                 "size_text": "96ml", "effective_price_lkr": 3500}
            ],
            "product_intel_offers": [],
            "product_intel_matches": [],
            "product_intel_searches": [
                {"id": "q1", "own_product_id": "p1", "status": "running", "stores": []}
            ],
            "product_intel_suggestions": [],
            "product_intel_data_epoch": [{"id": 1, "epoch": 1}],
        }
    )
    return db


def _js(handle, title, variant_id=11, cents=300000):
    """A single-product read. Unlike the feed, it carries the barcode."""
    return {
        "id": variant_id * 10, "handle": handle, "title": title, "vendor": "COSRX",
        "type": "Essence", "images": ["//cdn.example/a.jpg"],
        "variants": [{"id": variant_id, "title": "Default Title", "price": cents,
                      "compare_at_price": None, "available": True, "barcode": BARCODE,
                      "sku": f"S{variant_id}"}],
    }


def _suggest(*pairs):
    return {"resources": {"results": {"products": [
        {"handle": handle, "title": title} for handle, title in pairs
    ]}}}


LISTINGS = {"snail": (OURS, 11), "snail-pack": (OURS + " x2 Twin Pack", 22),
            "snail-big": ("COSRX Advanced Snail 96 Mucin Essence 150ml", 33)}


def _routes(listings=None, **overrides):
    listings = LISTINGS if listings is None else listings

    def route(url):
        if url.endswith("/robots.txt"):
            return (404, b"")
        for fragment, response in overrides.items():
            if fragment in url:
                return response
        if "/search/suggest.json" in url:
            return (200, json.dumps(_suggest(*[(h, t) for h, (t, _) in listings.items()])).encode())
        for handle, (title, variant_id) in listings.items():
            if f"/products/{handle}.js" in url:
                return (200, json.dumps(_js(handle, title, variant_id)).encode())
        raise AssertionError(f"unexpected request: {url}")

    return route


class PaidSession:
    def __init__(self, body):
        self.body = body
        self.posts = []

    def post(self, url, **kwargs):
        self.posts.append(kwargs["json"]["input"][0])
        record = [{"page_html": self.body}]
        return type("R", (), {"status_code": 200, "text": json.dumps(record)})()


def _run(db, route, *, paid=None, **kwargs):
    sessions = []

    def searcher(store, product, variants, saved, *, db, cap, stop_check):
        session = FakeSession(route)
        sessions.append(session)
        now = [0.0]
        client = PoliteHttp(
            session=session, sleep=lambda s: now.__setitem__(0, now[0] + s),
            clock=lambda: now[0], jitter=lambda: 0.0, min_interval_sec=0,
            rate_limit_budget_sec=checks.RATE_LIMIT_WAIT_SEC,
            host_cooldowns=MemoryHostCooldownStore(), stop_check=stop_check,
        )
        return search.search_one_store(
            store, product, variants, saved, db=db, cap=cap, stop_check=stop_check,
            client=client, transport_options={"session": paid, "sleep": lambda _s: None},
        )

    status = search.run_search(
        db.tables["product_intel_searches"][0], db=db, db_factory=lambda: db,
        searcher=searcher, **kwargs,
    )
    return status, [url for session in sessions for url in session.calls]


def _job(db):
    return db.tables["product_intel_searches"][0]


def _entry(db, domain):
    return next(item for item in _job(db)["stores"] if item["domain"] == domain)


def _suggestion(db, handle):
    return next(row for row in db.tables["product_intel_suggestions"]
                if row["offer"]["handle"] == handle)


def _decide(db, suggestion, state):
    """The two rows the web app writes when a person decides a suggestion."""
    offer = {**copy.deepcopy(suggestion["offer"]), "id": str(uuid.uuid4())}
    db.tables["product_intel_offers"].append(offer)
    match = {"id": str(uuid.uuid4()), "own_variant_id": suggestion["own_variant_id"],
             "store_id": suggestion["store_id"], "offer_id": offer["id"], "state": state,
             "reviewed_by": "person", "reviewed_at": "2026-12-11T09:00:00+00:00",
             **copy.deepcopy(suggestion["pair"])}
    match["confidence"] = "confirmed" if state == "accepted" else match["confidence"]
    db.tables["product_intel_matches"].append(match)
    suggestion["status"] = state
    return offer, match


def test_search_writes_suggestions_and_never_an_offer_or_a_match():
    db = _db()
    status, _ = _run(db, _routes())

    assert status == "complete"
    assert db.tables["product_intel_offers"] == []
    assert db.tables["product_intel_matches"] == []
    assert {row["offer"]["handle"] for row in db.tables["product_intel_suggestions"]} == set(LISTINGS)
    assert (_entry(db, "shop.lk")["status"], _entry(db, "shop.lk")["found"]) == ("found", 3)
    assert _suggestion(db, "snail")["offer"]["gtin"] is None, "a scan would not have it"


def test_a_wrong_size_or_bundle_suggestion_says_so():
    db = _db()
    _run(db, _routes())
    codes = {handle: [f["code"] for f in _suggestion(db, handle)["flags"]] for handle in LISTINGS}
    assert codes["snail"] == []
    assert "bundle" in codes["snail-pack"]
    assert "size" in codes["snail-big"]


def _full_scan(db, handles):
    """The real scan write path, over the feed's version of these listings."""
    store_row = next(r for r in db.tables["product_intel_stores"] if r["id"] == "s-shop")
    store = StoreConfig.from_row(store_row)
    rows = []
    for handle in handles:
        title, variant_id = LISTINGS[handle]
        product = new_product.feed_product(_js(handle, title, variant_id))
        for variant in product["variants"]:
            variant.pop("barcode")  # products.json has none
            rows.append(shopify._variant_row(store, product, variant))
    result = ExtractionResult(store_domain="shop.lk", route="shopify_feed", scope="full_catalogue")
    result.status, result.offers, result.records_read = "complete", rows, len(rows)
    handle_result(
        job={"id": "j"}, scan={"id": str(uuid.uuid4()), "scope": "full_catalogue"},
        store_row=store_row, result=result, db=db,
    )


def test_a_scan_never_accepts_or_rejects_a_suggestion():
    db = _db()
    _run(db, _routes())
    before = copy.deepcopy(db.tables["product_intel_suggestions"])
    _full_scan(db, [])
    assert db.tables["product_intel_suggestions"] == before
    assert db.tables["product_intel_matches"] == []


def test_the_next_full_scan_keeps_an_accepted_listing_and_its_match():
    db = _db()
    _run(db, _routes())
    offer, match = _decide(db, _suggestion(db, "snail"), "accepted")
    kept = copy.deepcopy(match)

    for _ in range(2):
        _full_scan(db, ["snail"])

    [stored] = [r for r in db.tables["product_intel_offers"] if r["handle"] == "snail"]
    assert (stored["id"], stored["missing_full_scans"], stored["removed_at"]) == (offer["id"], 0, None)
    [after] = [r for r in db.tables["product_intel_matches"] if r["offer_id"] == offer["id"]]
    assert (after["state"], after["evidence_hash"], after["reviewed_by"]) == (
        "accepted", kept["evidence_hash"], "person")


def test_check_price_reads_an_accepted_suggestion():
    db = _db()
    _run(db, _routes())
    offer, _ = _decide(db, _suggestion(db, "snail"), "accepted")
    entries, _, _, _ = checks.plan_stores({"own_product_id": "p1"}, db=db)
    shop = next(entry for entry in entries if entry["domain"] == "shop.lk")
    assert [item["url"] for item in shop["listings"]] == [offer["source_url"]]


def test_a_rejected_suggestion_never_comes_back():
    db = _db()
    _run(db, _routes())
    _decide(db, _suggestion(db, "snail-pack"), "rejected")
    others = [r for r in db.tables["product_intel_suggestions"] if r["status"] == "suggested"]
    db.tables["product_intel_suggestions"] = others  # even without its own row
    _run(db, _routes())
    handles = [r["offer"]["handle"] for r in db.tables["product_intel_suggestions"]]
    assert "snail-pack" not in handles


def test_a_store_already_matched_is_not_searched():
    db = _db()
    _run(db, _routes())
    _decide(db, _suggestion(db, "snail"), "accepted")
    _, calls = _run(db, _routes())
    assert calls == []
    assert _entry(db, "shop.lk")["status"] == "already_matched"


def test_a_robots_blocked_store_is_never_requested():
    db = _db(_store("s-orion", "orionxoxo.lk"), _store("s-shop", "shop.lk"))
    _, calls = _run(db, _routes())
    assert not [url for url in calls if "orionxoxo" in url]
    assert _entry(db, "orionxoxo.lk")["status"] == "skipped"
    assert "robots.txt" in _entry(db, "orionxoxo.lk")["message"]


def test_one_store_failing_leaves_the_others_and_is_not_called_empty():
    db = _db(_store("s-bad", "bad.lk"), _store("s-shop", "shop.lk"))
    status, _ = _run(db, _routes(**{"bad.lk/search": (500, b"")}))
    assert status == "partial"
    assert _entry(db, "bad.lk")["status"] == "failed"
    assert _entry(db, "shop.lk")["found"] == 3


def test_an_empty_answer_is_no_new_listings():
    db = _db()
    status, _ = _run(db, _routes(listings={}))
    assert status == "complete"
    assert _entry(db, "shop.lk")["status"] == "none"


def _limited(_url=None):
    return FakeResponse(429, b"", {"Retry-After": "1"})


def _reservations(db, allowed=True):
    reserved = []

    def reserve(_db, params):
        reserved.append(params)
        return [{"allowed": allowed, "used": len(reserved)}]

    db.rpc_handlers[repo.RESERVE_BRIGHTDATA_RPC] = reserve
    return reserved


def test_429_twice_falls_back_to_bright_data(monkeypatch):
    _enable_brightdata(monkeypatch, "shop.lk")
    db = _db()
    reserved = _reservations(db)
    paid = PaidSession(json.dumps(_suggest()))
    _run(db, _routes(**{"/search/suggest.json": _limited()}), paid=paid)
    assert paid.posts and len(reserved) == len(paid.posts)
    assert _entry(db, "shop.lk")["status"] == "none"
    assert _job(db)["credits_used"] == len(paid.posts)


def test_a_spent_budget_sends_nothing_paid_and_says_blocked(monkeypatch):
    _enable_brightdata(monkeypatch, "shop.lk")
    db = _db()
    _reservations(db, allowed=False)
    paid = PaidSession("{}")
    _run(db, _routes(**{"/search/suggest.json": _limited()}), paid=paid)
    assert paid.posts == []
    assert _entry(db, "shop.lk")["status"] == "blocked"


def test_one_search_never_passes_its_credit_cap(monkeypatch):
    domains = [f"shop{n}.lk" for n in range(5)]
    _enable_brightdata(monkeypatch, ",".join(domains))
    db = _db(*[_store(f"s{n}", domain) for n, domain in enumerate(domains)])
    reserved = _reservations(db)
    paid = PaidSession(json.dumps(_suggest()))
    _run(db, _routes(**{"/search/suggest.json": _limited()}), paid=paid, credit_limit=3)
    assert len(paid.posts) == len(reserved) == 3
    assert _job(db)["credits_used"] == 3
    assert "blocked" in {entry["status"] for entry in _job(db)["stores"]}


def test_woo_searches_shorter_queries_and_keys_rows_as_a_scan_does():
    db = _db(_store("s-woo", "woo.lk", "woo_store_api"))
    item = {"id": 77, "name": OURS, "slug": "snail", "permalink": "https://woo.lk/product/snail/",
            "is_in_stock": True,
            "prices": {"price": "300000", "regular_price": "300000", "sale_price": "300000",
                       "currency_code": "LKR", "currency_minor_unit": 2}}
    answers = iter([[], [item]])

    def route(url):
        if url.endswith("/robots.txt"):
            return (404, b"")
        assert "/wp-json/wc/store/v1/products?search=" in url
        return (200, json.dumps(next(answers)).encode())

    _, calls = _run(db, route)
    assert len([url for url in calls if "search=" in url]) == 2
    [row] = db.tables["product_intel_suggestions"]
    assert (row["external_product_id"], row["variant_key"]) == ("77", "")
    assert row["offer"]["effective_price_lkr"] == 3000.0
    assert row["offer"]["extraction_route"] and row["offer"]["source_url"], "both NOT NULL"


def test_a_pair_the_matcher_would_not_propose_still_has_evidence():
    ours = {"id": "v", "title": OURS, "brand_key": "cosrx", "size_value": 96, "size_unit": "ml"}
    theirs = {"id": "o", "store_id": "s", "title": "COSRX Snail Cream", "brand_key": "cosrx"}
    assert matching.build_candidate(ours, theirs) is None
    pair = search.pair_for(ours, theirs)
    assert (pair["confidence"], pair["reason"]) == ("name_weak", "weak_name")
    assert pair["evidence_hash"] == matching.evidence_hash(pair["evidence"])
