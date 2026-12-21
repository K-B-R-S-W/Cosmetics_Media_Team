"""The "read only the missing pages" pass and the pages that redirect."""

from __future__ import annotations

from types import SimpleNamespace

from product_intel import worker

A = "https://watsans.lk/product-details/a"
OLD = "https://watsans.lk/product-details/old-name"
NEW = "https://watsans.lk/product-details/new-name"


class _Client:
    def fetch(self, url, cap=None):
        return SimpleNamespace(
            ok=True, blocked=False, status=200, text="", error=None, error_class=None,
            final_url=NEW if url == OLD else url,
        )


def _parser(text, url, store):
    return [{"source_url": url, "title": "Thing"}], True


def test_a_redirected_page_counts_as_read_so_the_store_can_complete(monkeypatch):
    saved: list[dict] = []
    monkeypatch.setattr(worker, "_custom_urls_for_scope", lambda store, client: [A, OLD])
    monkeypatch.setattr(worker.repo, "list_offers_for_store", lambda *a, **k: [{"source_url": A}])
    monkeypatch.setattr(worker.repo, "list_read_urls", lambda *a, **k: [])
    monkeypatch.setattr(worker.repo, "upsert_read_urls", lambda rows, **k: saved.extend(rows))
    store = SimpleNamespace(id="s", domain="watsans.lk", extraction_route="custom_jsonld")

    result = worker.read_missing_pages(
        _Client(), store, SimpleNamespace(PARSER=_parser), db=None, scan_id="sc"
    )

    assert result.status == "complete"
    assert [row["source_url"] for row in saved] == [OLD]
    assert {offer["source_url"] for offer in result.offers} == {A, NEW}
