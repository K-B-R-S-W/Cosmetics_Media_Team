"""Own-barcode backfill helpers: full-row updates, resume and stop."""

from __future__ import annotations

from product_intel import backfill_barcodes as backfill
from tests.product_intel_fake_db import FakeDb


def _store():
    return {"id": "s1", "domain": "cosmetics.lk", "is_own": True}


def _product(product_id="p1", handle="keune-tinta-color"):
    return {"id": product_id, "handle": handle, "external_product_id": "9001"}


def _variant(product_id="p1", external="1", barcode=None, gtin=None):
    return {
        "id": f"v-{external}",
        "own_product_id": product_id,
        "external_variant_id": external,
        "barcode": barcode,
        "gtin": gtin,
        "source_url": "https://cosmetics.lk/products/keune-tinta-color",
        "sku": "CE18_1",
        "title": "Keune Tinta Color 60ml",
        "stock_state": "in_stock",
    }


def test_flush_updates_full_rows_so_not_null_columns_survive():
    db = FakeDb({"product_intel_own_variants": [_variant()]})
    written = backfill._flush(
        db,
        [
            {
                "own_product_id": "p1",
                "external_variant_id": "1",
                "barcode": "8901234567890",
                "gtin": "8901234567890",
            }
        ],
    )
    assert written == 1
    row = db.tables["product_intel_own_variants"][0]
    assert row["barcode"] == "8901234567890"
    assert row["gtin"] == "8901234567890"
    assert row["source_url"] == "https://cosmetics.lk/products/keune-tinta-color"
    assert row["sku"] == "CE18_1"


def test_flush_never_creates_a_variant_that_is_not_stored():
    db = FakeDb({"product_intel_own_variants": []})
    written = backfill._flush(
        db,
        [
            {
                "own_product_id": "p1",
                "external_variant_id": "9",
                "barcode": "8901234567890",
                "gtin": "8901234567890",
            }
        ],
    )
    assert written == 0
    assert db.tables["product_intel_own_variants"] == []


def test_variant_targets_exclude_debug_rows(monkeypatch):
    db = FakeDb(
        {
            "product_intel_own_products": [
                {"id": "p1", "handle": "keune-tinta-color", "store_id": "s1"},
                {"id": "p2", "handle": "debug-bulk-0", "store_id": "s1"},
            ],
            "product_intel_own_variants": [_variant("p1"), _variant("p2")],
        }
    )
    products, by_product = backfill._variant_targets(db, _store())
    assert [row["handle"] for row in products] == ["keune-tinta-color"]
    assert list(by_product) == ["p1"]


def test_resume_skips_a_variant_that_already_has_a_barcode(monkeypatch):
    db = FakeDb(
        {
            "product_intel_stores": [
                {
                    "id": "s1",
                    "domain": "cosmetics.lk",
                    "is_own": True,
                    "platform": "shopify",
                    "extraction_route": "shopify_feed_country_lk",
                    "base_url": "https://u71ajc-11.myshopify.com",
                    "feed_origin": "https://u71ajc-11.myshopify.com",
                    "brand_source": "vendor",
                    "stock_source": "country_lk_feed",
                }
            ],
            "product_intel_own_products": [_product()],
            "product_intel_own_variants": [
                _variant(external="1", barcode="8901234567890", gtin="8901234567890")
            ],
        }
    )
    calls = {"n": 0}

    def fake_read(client, store, handle):
        calls["n"] += 1
        return None

    monkeypatch.setattr(backfill, "get_db", lambda: db)
    monkeypatch.setattr(backfill, "read_product_js", fake_read)
    monkeypatch.setattr(backfill.PoliteHttp, "close", lambda self: None)
    backfill.main(["--stop-file", "/nonexistent-stop-file"])
    assert calls["n"] == 0
