"""Add one of our products from a pasted link: no live network, a fake database.

The rules under test: the product is registered with the rows a scan would
write and the next own-store scan keeps it; only its own pairs are written; no
existing match of any product is changed or retired; no competitor is read.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from product_intel import brightdata_fallback as bd
from product_intel import checks, new_product
from product_intel.host_cooldowns import MemoryHostCooldownStore
from product_intel.polite_http import PoliteHttp
from db.migrate import destructive_reasons, non_idempotent_reasons
from product_intel.worker import _persist_own_catalogue
from tests.product_intel_fake_db import FakeDb
from tests.product_intel_fake_http import FakeSession

DB_DIR = Path(__file__).resolve().parents[1] / "db"

BARCODE = "4006381333931"
OTHER_BARCODE = "8809416470009"


@pytest.fixture(autouse=True)
def _no_brightdata(monkeypatch):
    for name in (bd.ENABLED_ENV, bd.HOSTS_ENV, bd.ALL_SHOPIFY_ENV, bd.API_KEY_ENV, bd.DATASET_ENV):
        monkeypatch.delenv(name, raising=False)


def _store(store_id, domain, *, is_own=False):
    return {
        "id": store_id,
        "domain": domain,
        "display_name": domain,
        "is_own": is_own,
        "is_enabled": True,
        "extraction_route": "shopify_feed_country_lk" if is_own else "shopify_feed",
        "base_url": f"https://{domain}",
        "feed_origin": None,
    }


def _offer(offer_id, store_id, title, *, brand="cosrx", gtin=None, size=96, price=3000):
    return {
        "id": offer_id,
        "store_id": store_id,
        "external_product_id": offer_id,
        "variant_key": offer_id,
        "title": title,
        "brand_key": brand,
        "gtin": gtin,
        "size_value": size,
        "size_unit": "ml",
        "stock_state": "in_stock",
        "currency": "LKR",
        "price_lkr": price,
        "effective_price_lkr": price,
        "source_url": f"https://shop.lk/products/{offer_id}",
        "observed_at": "2026-12-04T06:00:00+00:00",
    }


def _match(match_id, variant_id, offer_id, store_id, state, **extra):
    return {
        "id": match_id,
        "own_variant_id": variant_id,
        "store_id": store_id,
        "offer_id": offer_id,
        "state": state,
        "confidence": "name_strong",
        "reason": "strong_name",
        "evidence": {"name": {"score": 0.5}},
        "evidence_hash": f"h-{match_id}",
        **extra,
    }


SERUM = "COSRX Advanced Snail 96 Mucin Essence 96ml"


def _db():
    return FakeDb(
        {
            "product_intel_stores": [
                _store("own", "ours.myshopify.com", is_own=True),
                _store("s-a", "shop.lk"),
                _store("s-b", "other.lk"),
            ],
            "product_intel_own_products": [
                {"id": "p-old", "store_id": "own", "external_product_id": "5", "handle": "cleanser",
                 "title": "COSRX Gel Cleanser 150ml", "brand_key": "cosrx",
                 "source_url": "https://ours.myshopify.com/products/cleanser"}
            ],
            "product_intel_own_variants": [
                {"id": "v-old", "own_product_id": "p-old", "external_variant_id": "50",
                 "title": "COSRX Gel Cleanser 150ml", "brand_key": "cosrx", "size_value": 150,
                 "size_unit": "ml", "effective_price_lkr": 2000}
            ],
            "product_intel_offers": [
                _offer("o-name", "s-a", SERUM),
                _offer("o-bundle", "s-b", SERUM + " x2 Twin Pack", gtin=BARCODE),
                _offer("o-cleanser", "s-a", "COSRX Gel Cleanser 150ml", size=150),
                _offer("o-nobrand", "s-b", "Some Shampoo 200ml", brand=None, size=200),
                _offer("o-elsewhere", "s-a", "Cerave Lotion 236ml", brand="cerave", size=236),
            ],
            # Rows a careless single-product run would retire: a pending pair whose
            # offer it never produced, one on an offer it reads, and a person's call.
            "product_intel_matches": [
                _match("m-old", "v-old", "o-cleanser", "s-a", "pending"),
                _match("m-old-weak", "v-old", "o-name", "s-a", "pending"),
                _match("m-person", "v-old", "o-nobrand", "s-b", "rejected", reviewed_by="person"),
                _match("m-gone", "v-old", "o-not-in-store", "s-a", "pending"),
            ],
            "product_intel_checks": [
                {"id": "c1", "own_product_id": None, "product_handle": "snail-essence",
                 "status": "running", "stores": []}
            ],
            "product_intel_data_epoch": [{"id": 1, "epoch": 5}],
        }
    )


def _js(barcode=BARCODE):
    return json.dumps(
        {
            "id": 900,
            "handle": "snail-essence",
            "title": SERUM,
            "vendor": "COSRX",
            "type": "Essence",
            "images": ["//cdn.example/a.jpg"],
            "variants": [
                {"id": 9001, "title": "Default Title", "price": 350000, "compare_at_price": 400000,
                 "available": True, "barcode": barcode, "sku": "S1", "featured_image": None}
            ],
        }
    ).encode()


def _run(db, response=(200, None)):
    status, body = response
    session = FakeSession(
        lambda url: (404, b"") if url.endswith("/robots.txt") else (status, body or _js())
    )
    client = PoliteHttp(
        session=session,
        sleep=lambda _s: None,
        jitter=lambda: 0.0,
        min_interval_sec=0,
        host_cooldowns=MemoryHostCooldownStore(),
    )
    result = new_product.run_add(db.tables["product_intel_checks"][0], db=db, client=client)
    return result, session.calls


def _rows(db, table, **where):
    return [row for row in db.tables[table] if all(row.get(k) == v for k, v in where.items())]


def _product(db):
    return _rows(db, "product_intel_own_products", external_product_id="900")


def test_the_product_is_registered_and_matched_from_saved_offers():
    db = _db()
    status, calls = _run(db)

    assert status == "complete"
    assert all("ours.myshopify.com" in url for url in calls), "no competitor is read"
    [product] = _product(db)
    assert product["added_via"] == "link"
    assert (product["handle"], product["brand_key"]) == ("snail-essence", "cosrx")
    [variant] = _rows(db, "product_intel_own_variants", own_product_id=product["id"])
    assert (variant["effective_price_lkr"], variant["compare_at_lkr"]) == (3500.0, 4000.0)
    assert (variant["gtin"], variant["size_value"]) == (BARCODE, 96)
    mine = {
        row["offer_id"]: row["state"]
        for row in _rows(db, "product_intel_matches", own_variant_id=variant["id"])
    }
    assert set(mine) == {"o-name", "o-bundle"}
    assert mine["o-name"] == "accepted"
    check = db.tables["product_intel_checks"][0]
    assert check["own_product_id"] == product["id"]
    assert db.tables["product_intel_data_epoch"][0]["epoch"] == 6


def test_a_same_barcode_bundle_is_accepted_as_in_a_scan_and_flagged():
    db = _db()
    _run(db)
    listings = [item for entry in db.tables["product_intel_checks"][0]["stores"]
                for item in entry["listings"]]
    bundle = next(item for item in listings if item.get("offer_id") == "o-bundle")
    assert bundle["match_state"] == "accepted"
    assert "bundle" in [flag["code"] for flag in bundle["flags"]]


def test_no_existing_match_is_changed_or_retired():
    db = _db()
    before = copy.deepcopy(db.tables["product_intel_matches"])
    _run(db)
    after = {row["id"]: row for row in db.tables["product_intel_matches"]}
    for row in before:
        assert after[row["id"]] == row


def _rival(db):
    """Another product of ours that the same listing could be, with no match row yet."""
    db.tables["product_intel_own_variants"].append(
        {"id": "v-rival", "own_product_id": "p-old", "external_variant_id": "51",
         "title": "COSRX Advanced Snail 96 Mucin Essence Renewal 96ml",
         "brand_key": "cosrx", "size_value": 96, "size_unit": "ml", "effective_price_lkr": 3100,
         "country_edition": None}
    )


def _state(db, offer_id):
    [product] = _product(db)
    [variant] = _rows(db, "product_intel_own_variants", own_product_id=product["id"])
    [row] = _rows(db, "product_intel_matches", own_variant_id=variant["id"], offer_id=offer_id)
    return row["state"]


def test_a_listing_two_of_our_products_could_be_is_not_auto_confirmed():
    db = _db()
    _rival(db)
    before = copy.deepcopy(db.tables["product_intel_matches"])
    _run(db)
    assert _state(db, "o-name") == "pending"
    assert [row for row in db.tables["product_intel_matches"] if row["own_variant_id"] == "v-rival"] == []
    assert all(row in db.tables["product_intel_matches"] for row in before)


@pytest.mark.parametrize("state", ["accepted", "rejected"])
def test_a_persons_decision_is_never_changed_by_an_add(state):
    db = _db()
    decided = _match("m-human", "v-old", "o-name", "s-a", state, reviewed_by="person",
                     reviewed_at="2026-12-01T00:00:00+00:00")
    db.tables["product_intel_matches"][1] = decided
    _run(db)
    [after] = _rows(db, "product_intel_matches", id="m-human")
    assert after == decided


def test_the_next_own_store_scan_keeps_the_product_and_its_matches():
    db = _db()
    _run(db)
    [product] = _product(db)
    matches = copy.deepcopy(db.tables["product_intel_matches"])
    # The scan's feed: the same ids, and no barcodes.
    feed = new_product.feed_product(json.loads(_js()))
    store = new_product.StoreConfig.from_row(db.tables["product_intel_stores"][0])
    rows = [new_product.shopify._variant_row(store, feed, v) for v in feed["variants"]]
    scanned = new_product.shopify._product_row(
        store, feed, [{**row, "barcode_raw": None, "gtin": None} for row in rows]
    )

    _persist_own_catalogue(
        store_id="own", scan_id="scan-2", observed_at="2026-12-12T06:00:00+00:00",
        products=[scanned], db=db,
    )

    [kept] = _product(db)
    assert (kept["id"], kept["added_via"], kept["last_seen_scan_id"]) == (product["id"], "link", "scan-2")
    [variant] = _rows(db, "product_intel_own_variants", own_product_id=product["id"])
    assert variant["gtin"] == BARCODE, "the barcode read from .js is not erased"
    assert db.tables["product_intel_matches"] == matches

    # A scan whose feed lacks the product removes and marks nothing of ours.
    kept = copy.deepcopy(_product(db))
    _persist_own_catalogue(
        store_id="own", scan_id="scan-3", observed_at="2026-12-13T06:00:00+00:00",
        products=[], db=db,
    )
    assert _product(db) == kept
    assert db.tables["product_intel_matches"] == matches


def test_running_it_again_writes_nothing_twice():
    db = _db()
    _run(db)
    matches = copy.deepcopy(db.tables["product_intel_matches"])
    audits = len(db.tables.get("product_intel_review_decisions", []))
    _run(db)
    assert len(_product(db)) == 1
    assert db.tables["product_intel_matches"] == matches
    assert len(db.tables.get("product_intel_review_decisions", [])) == audits


def test_an_add_that_lost_its_variants_is_repaired_by_running_it_again(monkeypatch):
    db = _db()

    def fail(*_args, **_kwargs):
        raise RuntimeError("write failed")

    with monkeypatch.context() as patch:
        patch.setattr(new_product.repo, "upsert_own_variants_bulk", fail)
        with pytest.raises(RuntimeError):
            _run(db)
    [product] = _product(db)
    assert product["added_via"] == "link"

    status, _ = _run(db)
    assert status == "complete"
    assert len(_product(db)) == 1
    assert len(_rows(db, "product_intel_own_variants", own_product_id=product["id"])) == 1


@pytest.mark.parametrize(
    "response, words",
    [((404, b""), "no published product"), ((200, b"<html>"), "could not be read")],
)
def test_a_product_that_cannot_be_read_writes_nothing(response, words):
    db = _db()
    status, _ = _run(db, response)
    assert status == "failed"
    assert words in db.tables["product_intel_checks"][0]["error_message"]
    assert not _product(db)
    assert len(db.tables["product_intel_matches"]) == 4


def test_only_the_brand_and_unbranded_offers_are_loaded():
    db = _db()

    def ids(variant):
        return {row["id"] for row in new_product.saved_offers_for([variant], db=db)}

    assert ids({"brand_key": "cosrx"}) == {"o-name", "o-bundle", "o-cleanser", "o-nobrand"}
    # Without a brand of our own a scan compares with everything.
    assert len(ids({"brand_key": None})) == 5
    db.tables["product_intel_offers"][4]["gtin"] = OTHER_BARCODE
    assert "o-elsewhere" in ids({"brand_key": "cosrx", "gtin": OTHER_BARCODE})


def test_the_worker_hands_a_link_job_to_the_add(monkeypatch):
    seen = []
    monkeypatch.setattr(new_product, "run_add", lambda check, **_: seen.append(check) or "complete")
    assert checks.run_check({"id": "c9", "product_handle": "x"}, db=FakeDb()) == "complete"
    assert seen[0]["id"] == "c9"


def test_migration_063_is_additive_idempotent_and_reversible():
    sql = (DB_DIR / "migration_063_product_intel_add_by_link.sql").read_text(encoding="utf-8")
    assert destructive_reasons(sql) == []
    assert non_idempotent_reasons(sql) == []
    down = DB_DIR / "migration_063_product_intel_add_by_link_down.sql"
    assert "DROP COLUMN IF EXISTS added_via" in down.read_text(encoding="utf-8")
