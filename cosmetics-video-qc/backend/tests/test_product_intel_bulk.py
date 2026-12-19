"""Bulk-write tests: equivalence, chunk boundaries and retry per chunk."""

from __future__ import annotations

import pytest

from product_intel import repository as repo
from tests.product_intel_fake_db import FakeDb


class FailingChunkDb(FakeDb):
    """Fakes a transient failure on the Nth bulk upsert call."""

    def __init__(self, tables=None, *, fail_on: int = 1, transient: bool = True):
        super().__init__(tables)
        self.fail_on = fail_on
        self.transient = transient
        self.upsert_calls = 0

    def table(self, name):
        query = super().table(name)

        def execute():
            if query.op == "upsert":
                self.upsert_calls += 1
                if self.upsert_calls == self.fail_on:
                    if self.transient:
                        raise RuntimeError("SSL: SSLV3_ALERT_BAD_RECORD_MAC")
                    raise RuntimeError("permission denied for table")
            return original_execute()

        original_execute = query.execute
        query.execute = execute
        return query


def _offers(count: int, start: int = 0) -> list[dict]:
    return [
        {
            "store_id": "s1",
            "external_product_id": f"p{index}",
            "variant_key": "",
            "title": f"Offer {index}",
            "effective_price_lkr": 1000 + index,
        }
        for index in range(start, start + count)
    ]


def test_bulk_upsert_matches_the_row_by_row_result():
    rows = _offers(450)
    bulk_db = FakeDb({"product_intel_offers": []})
    bulk = repo.upsert_offers_bulk(rows, db=bulk_db)

    row_db = FakeDb({"product_intel_offers": []})
    for row in rows:
        repo.upsert_offer(row, db=row_db)

    assert len(bulk["rows"]) == len(rows)
    assert bulk["chunks"] == 3
    assert bulk["stopped"] is False
    bulk_titles = sorted(row["title"] for row in bulk_db.tables["product_intel_offers"])
    row_titles = sorted(row["title"] for row in row_db.tables["product_intel_offers"])
    assert bulk_titles == row_titles


def test_chunk_boundaries_are_exact():
    cases = {
        0: 0,
        1: 1,
        199: 1,
        200: 1,
        201: 2,
        400: 2,
        401: 3,
    }
    for count, expected_chunks in cases.items():
        db = FakeDb({"product_intel_offers": []})
        result = repo.upsert_offers_bulk(_offers(count), db=db)
        assert result["chunks"] == expected_chunks, count
        assert len(result["rows"]) == count, count


def test_custom_chunk_size_is_honoured():
    db = FakeDb({"product_intel_offers": []})
    result = repo.upsert_offers_bulk(_offers(10), db=db, chunk_size=4)
    assert result["chunks"] == 3
    assert len(db.tables["product_intel_offers"]) == 10


def test_a_transient_failure_retries_the_whole_chunk(monkeypatch):
    monkeypatch.setattr(repo.time, "sleep", lambda _seconds: None)
    db = FailingChunkDb({"product_intel_offers": []}, fail_on=2)
    result = repo.upsert_offers_bulk(_offers(450), db=db)
    assert result["stopped"] is False
    assert len(result["rows"]) == 450
    assert len(db.tables["product_intel_offers"]) == 450
    assert db.upsert_calls == 4


def test_a_non_transient_failure_is_not_retried(monkeypatch):
    monkeypatch.setattr(repo.time, "sleep", lambda _seconds: None)
    db = FailingChunkDb({"product_intel_offers": []}, fail_on=1, transient=False)
    with pytest.raises(RuntimeError, match="permission denied"):
        repo.upsert_offers_bulk(_offers(10), db=db)
    assert db.upsert_calls == 1


def test_stop_between_chunks_keeps_completed_chunks():
    db = FakeDb({"product_intel_offers": []})
    calls = {"n": 0}

    def stop():
        calls["n"] += 1
        return calls["n"] > 1

    result = repo.upsert_offers_bulk(_offers(450), db=db, stop_check=stop)
    assert result["stopped"] is True
    assert result["chunks"] == 1
    assert len(db.tables["product_intel_offers"]) == 200


def test_own_products_bulk_keeps_idempotent_conflict_keys():
    rows = [
        {
            "id": f"prod-{index}",
            "store_id": "s1",
            "external_product_id": f"p{index}",
            "title": f"Product {index}",
        }
        for index in range(3)
    ]
    db = FakeDb({"product_intel_own_products": []})
    repo.upsert_own_products_bulk(rows, db=db)
    repo.upsert_own_products_bulk(rows, db=db)
    assert len(db.tables["product_intel_own_products"]) == 3


def test_select_all_splits_a_long_in_list(monkeypatch):
    rows = [
        {"id": f"v-{index}", "own_product_id": f"p{index % 3}", "external_variant_id": str(index)}
        for index in range(2500)
    ]
    db = FakeDb({"product_intel_own_variants": rows})
    product_ids = [f"p{index}" for index in range(3)]
    result = repo.select_all(
        "product_intel_own_variants",
        filters=(("own_product_id", product_ids),),
        db=db,
    )
    assert len(result) == 2500
    assert len({row["id"] for row in result}) == 2500


def test_select_all_handles_many_ids_without_duplicates(monkeypatch):
    rows = [{"id": f"row-{index}", "own_product_id": f"p{index}"} for index in range(450)]
    db = FakeDb({"product_intel_own_variants": rows})
    ids = [f"p{index}" for index in range(450)]
    result = repo.select_all(
        "product_intel_own_variants",
        filters=(("own_product_id", ids),),
        db=db,
    )
    assert len(result) == 450
    assert len({row["id"] for row in result}) == 450


def test_select_all_pages_past_the_rest_cap(monkeypatch):
    rows = [{"id": f"row-{index}", "store_id": "s1"} for index in range(2500)]
    db = FakeDb({"product_intel_offers": rows})
    result = repo.select_all("product_intel_offers", db=db, page_size=1000)
    assert len(result) == 2500
    limited = repo.select_all("product_intel_offers", db=db, page_size=1000, max_rows=1500)
    assert len(limited) == 1500


def test_the_same_offer_twice_in_one_scan_is_saved_once_and_the_last_read_wins():
    first = _offers(3)
    again = dict(first[1], title="Offer 1 (read again)", effective_price_lkr=1)
    db = FakeDb({"product_intel_offers": []})
    result = repo.upsert_offers_bulk(first + [again], db=db)
    saved = db.tables["product_intel_offers"]
    assert len(saved) == 3
    assert len(result["rows"]) == 3
    assert {row["title"] for row in saved} == {"Offer 0", "Offer 1 (read again)", "Offer 2"}


def test_offers_that_differ_only_by_variant_are_not_merged():
    rows = _offers(1) + [dict(_offers(1)[0], variant_key="500ml")]
    db = FakeDb({"product_intel_offers": []})
    repo.upsert_offers_bulk(rows, db=db)
    assert len(db.tables["product_intel_offers"]) == 2
