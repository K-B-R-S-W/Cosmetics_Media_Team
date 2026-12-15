"""Bootstrap queues one direct-only search per never-searched own product, once."""

from __future__ import annotations

from product_intel import bootstrap
from product_intel import repository as repo
from product_intel import search


def _patch(monkeypatch, products, searched, stores):
    created = []
    monkeypatch.setattr(repo, "select_all", lambda table, **k: [{"id": p, "created_at": "x"} for p in products])
    monkeypatch.setattr(repo, "searched_product_ids", lambda **k: set(searched))
    monkeypatch.setattr(repo, "list_stores", lambda **k: stores)
    monkeypatch.setattr(repo, "create_searches", lambda records, **k: created.extend(records) or len(records))
    return created


def test_only_never_searched_products_are_queued_with_the_bootstrap_mark(monkeypatch):
    created = _patch(monkeypatch, ["p1", "p2", "p3"], {"p2"}, [{"id": "s1", "is_own": False}])
    out = bootstrap.enqueue_bootstrap()
    assert out["queued"] == 2 and out["products"] == 2
    assert [r["own_product_id"] for r in created] == ["p1", "p3"]
    assert all(r["status"] == "queued" and r["stores"][0]["bootstrap"] is True for r in created)


def test_limit_and_dry_run(monkeypatch):
    created = _patch(monkeypatch, ["p1", "p2", "p3"], set(), [{"id": "s1"}])
    assert bootstrap.enqueue_bootstrap(limit=2, dry_run=True) == {"products": 2, "queued": 0, "stores": 1, "dry_run": True}
    assert created == []
    assert bootstrap.enqueue_bootstrap(limit=2)["queued"] == 2


def test_nothing_is_queued_when_there_are_no_competitor_stores(monkeypatch):
    created = _patch(monkeypatch, ["p1"], set(), [{"id": "own", "is_own": True}])
    assert bootstrap.enqueue_bootstrap()["queued"] == 0
    assert created == []


def test_a_bootstrap_job_gets_no_paid_credits_and_a_manual_one_keeps_its_cap():
    assert search.credit_limit_for({"stores": [{"bootstrap": True}]}, 12) == 0
    assert search.credit_limit_for({"stores": []}, 12) == 12
    assert search.credit_limit_for({}, 12) == 12
    assert search.credit_limit_for({"stores": [{"store_id": "s", "status": "queued"}]}, 12) == 12
