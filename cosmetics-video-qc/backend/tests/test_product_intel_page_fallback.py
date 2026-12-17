"""Bright Data fallback for shops read page by page. No network."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from product_intel import page_fallback as pf
from product_intel.polite_http import FetchResult


class Inner:
    user_agent = "test"

    def __init__(self, answers, refused=False):
        self.answers = list(answers)
        self.refused = refused
        self.calls = []

    def fetch(self, url, **_kw):
        self.calls.append(url)
        kind = self.answers.pop(0)
        if kind == "ok":
            return FetchResult(url=url, status=200, text="direct")
        return FetchResult(url=url, error=kind, error_class=kind, blocked=kind in pf._REFUSED)

    def robots_refused(self, _url):
        return self.refused

    def close(self):
        pass


class Transport:
    def __init__(self, robots="", fail=False):
        self.urls = []
        self.robots = robots
        self.fail = fail

    def can_spend(self):
        return True

    def fetch_document(self, url, decode):
        self.urls.append(url)
        if self.fail:
            return SimpleNamespace(failure="brightdata_http", document=None)
        body = self.robots if url.endswith("robots.txt") else "<p>paid</p>"
        return SimpleNamespace(failure=None, document=decode(body or "User-agent: *"))

    def close(self):
        pass


def _client(answers, **kw):
    inner = Inner(answers, refused=kw.pop("refused", False))
    transport = Transport(**kw)
    return pf.FallbackClient(inner, transport), inner, transport


def test_a_page_that_loads_costs_nothing():
    client, _inner, transport = _client(["ok", "ok"])
    assert client.fetch("https://a.lk/1").text == "direct"
    assert client.fetch("https://a.lk/2").text == "direct"
    assert transport.urls == []


def test_a_missing_page_is_not_retried_with_money():
    client, _inner, transport = _client(["http_404"])
    assert client.fetch("https://a.lk/1").error_class == "http_404"
    assert transport.urls == []


def test_one_timeout_pays_for_that_page_only():
    client, inner, transport = _client(["network", "ok"])
    assert client.fetch("https://a.lk/1").text == "<p>paid</p>"
    assert client.fetch("https://a.lk/2").text == "direct"
    assert transport.urls == ["https://a.lk/1"]


def test_three_timeouts_in_a_row_move_the_rest_of_the_scan():
    client, inner, transport = _client(["network"] * 3)
    for n in range(5):
        assert client.fetch(f"https://a.lk/{n}").ok
    assert len(inner.calls) == 3


@pytest.mark.parametrize("kind", ["http_403", "captcha", "http_429"])
def test_a_refusal_moves_the_scan_at_once(kind):
    client, inner, _transport = _client([kind])
    assert client.fetch("https://a.lk/1").ok
    assert client.fetch("https://a.lk/2").ok
    assert len(inner.calls) == 1


def test_a_robots_rule_is_obeyed():
    client, _inner, transport = _client(["robots_disallowed"])
    assert client.fetch("https://a.lk/1").error_class == "robots_disallowed"
    assert transport.urls == []


def test_when_robots_itself_is_refused_it_is_read_and_still_obeyed():
    rules = "User-agent: *\nDisallow: /private/"
    client, _inner, transport = _client(["robots_disallowed"], refused=True, robots=rules)
    assert client.fetch("https://a.lk/product/1").ok
    assert not client.fetch("https://a.lk/private/1").ok
    assert "https://a.lk/private/1" not in transport.urls


def test_repeated_paid_failures_stop_the_spending():
    client, _inner, transport = _client(["http_403"], fail=True)
    for n in range(20):
        client.fetch(f"https://a.lk/{n}")
    assert len(transport.urls) <= pf.MAX_PAID_FAILURES_IN_A_ROW


def test_the_page_cap():
    class Real(Transport):
        credits_reserved = 0

        def fetch_document(self, url, decode):
            self.credits_reserved += 1
            return super().fetch_document(url, decode)

    capped = pf._Capped(Real(), 2)
    spent = 0
    while capped.can_spend():
        capped.fetch_document("https://a.lk/x", lambda body: body)
        spent += 1
    assert spent == 2


STORE = SimpleNamespace(id="s", is_own=False, extraction_route="custom_generic")


@pytest.mark.parametrize("env,store", [
    ({}, STORE),
    ({"PRODUCT_INTEL_BRIGHTDATA_ALL_STORES": "true"}, STORE),
    ({"PRODUCT_INTEL_BRIGHTDATA_ALL_STORES": "true", "PRODUCT_INTEL_BRIGHTDATA_ENABLED": "true",
      "BRIGHTDATA_API_KEY": "k", "BRIGHTDATA_FETCH_DATASET_ID": "d"},
     SimpleNamespace(id="s", is_own=False, extraction_route="shopify_feed")),
], ids=["off", "no-key", "shopify"])
def test_the_client_is_untouched_unless_switched_on(monkeypatch, env, store):
    for name in ["PRODUCT_INTEL_BRIGHTDATA_ALL_STORES", "PRODUCT_INTEL_BRIGHTDATA_ENABLED",
                 "BRIGHTDATA_API_KEY", "BRIGHTDATA_FETCH_DATASET_ID"]:
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    client = object()
    assert pf.wrap(client, store, scan_id=None, db=None) is client


def test_switched_on_it_wraps_a_custom_shop(monkeypatch):
    for name, value in {"PRODUCT_INTEL_BRIGHTDATA_ALL_STORES": "true", "PRODUCT_INTEL_BRIGHTDATA_ENABLED": "true",
                        "BRIGHTDATA_API_KEY": "k", "BRIGHTDATA_FETCH_DATASET_ID": "d"}.items():
        monkeypatch.setenv(name, value)
    wrapped = pf.wrap(Inner([]), STORE, scan_id=None, db=None)
    assert isinstance(wrapped, pf.FallbackClient)


def test_one_dropped_paid_request_is_retried():
    class Flaky(Transport):
        def fetch_document(self, url, decode):
            self.fail = not self.urls
            return super().fetch_document(url, decode)

    transport = Flaky()
    client = pf.FallbackClient(Inner(["http_403"]), transport)
    assert client.fetch("https://a.lk/1").ok
    assert transport.urls == ["https://a.lk/1"] * 2


def test_union_chemists_reads_only_its_product_sitemaps():
    from product_intel.extract.custom import registry, unionchemists
    from product_intel.models import StoreConfig

    seen = []

    class Client:
        def fetch(self, url, **_kw):
            seen.append(url)
            return FetchResult(url=url, status=500, error="x", error_class="http_500")

    store = StoreConfig(id="s", domain="unionchemistspharmacy.lk", display_name="Union", is_own=False,
                        platform="custom", extraction_route="custom_generic", base_url=unionchemists.BASE)
    result = unionchemists.read(Client(), store)
    assert registry.module_for(store.domain) is unionchemists
    assert seen == list(unionchemists.SITEMAP_URLS)
    assert result.status == "failed"


def test_one_unreadable_page_is_not_a_block_but_a_run_of_them_is():
    client, _inner, _transport = _client(["http_403"], fail=True)
    results = [client.fetch(f"https://a.lk/{n}") for n in range(8)]
    assert not results[0].ok and not results[0].blocked
    assert results[-1].blocked


def _timed(answers):
    now = {"t": 0.0}
    inner = Inner(answers)
    transport = Transport()
    client = pf.FallbackClient(inner, transport, clock=lambda: now["t"])
    return client, inner, transport, now


def test_after_network_failures_direct_is_retried_and_resumed():
    client, inner, transport, now = _timed(["network"] * 3 + ["ok"] * 3)
    for n in range(3):
        client.fetch(f"https://a.lk/{n}")
    now["t"] = pf.DIRECT_RETRY_SEC - 1
    assert client.fetch("https://a.lk/early").text == "<p>paid</p>"
    assert len(inner.calls) == 3
    now["t"] = pf.DIRECT_RETRY_SEC
    for n in range(3):
        assert client.fetch(f"https://a.lk/back{n}").text == "direct"
    assert [url for url in transport.urls if "robots" not in url] == [
        "https://a.lk/0", "https://a.lk/1", "https://a.lk/2", "https://a.lk/early",
    ]


def test_a_failed_retry_waits_another_interval():
    client, inner, _transport, now = _timed(["network"] * 4 + ["ok"])
    for n in range(3):
        client.fetch(f"https://a.lk/{n}")
    now["t"] = pf.DIRECT_RETRY_SEC
    assert client.fetch("https://a.lk/probe").text == "<p>paid</p>"
    now["t"] += pf.DIRECT_RETRY_SEC - 1
    assert client.fetch("https://a.lk/wait").text == "<p>paid</p>"
    assert len(inner.calls) == 4
    now["t"] += 1
    assert client.fetch("https://a.lk/again").text == "direct"


def test_a_missing_page_on_the_retry_counts_as_the_site_answering():
    client, _inner, _transport, now = _timed(["network"] * 3 + ["http_404", "ok"])
    for n in range(3):
        client.fetch(f"https://a.lk/{n}")
    now["t"] = pf.DIRECT_RETRY_SEC
    assert client.fetch("https://a.lk/gone").error_class == "http_404"
    assert client.fetch("https://a.lk/next").text == "direct"


@pytest.mark.parametrize("kind", ["http_401", "http_403", "captcha", "http_429"])
def test_a_refusal_is_never_retried_directly(kind):
    client, inner, _transport, now = _timed([kind])
    client.fetch("https://a.lk/1")
    now["t"] = pf.DIRECT_RETRY_SEC * 100
    assert client.fetch("https://a.lk/2").text == "<p>paid</p>"
    assert len(inner.calls) == 1


def test_a_refusal_on_the_retry_stops_further_retries():
    client, inner, _transport, now = _timed(["network"] * 3 + ["http_403"])
    for n in range(3):
        client.fetch(f"https://a.lk/{n}")
    now["t"] = pf.DIRECT_RETRY_SEC
    client.fetch("https://a.lk/probe")
    now["t"] *= 100
    client.fetch("https://a.lk/later")
    assert len(inner.calls) == 4


def test_direct_failures_are_recorded_in_the_scan_notes():
    client, _inner, _transport, _now = _timed(["network", "http_503", "network"])
    for n in range(3):
        client.fetch(f"https://a.lk/{n}")
    result = SimpleNamespace(notes=[])
    pf.annotate(client, result)
    assert result.notes == [
        "retrieved via Bright Data fallback: 3 pages",
        "direct read failures: network x2, http_503 x1",
    ]


def test_each_paid_page_is_reported_and_the_robots_read_is_not():
    ticks = []
    client = pf.FallbackClient(Inner(["http_403"]), Transport(), page_tick=lambda: ticks.append(1))
    for n in range(5):
        assert client.fetch(f"https://a.lk/{n}").ok
    assert len(ticks) == 5


def test_a_page_the_fallback_could_not_read_is_not_reported():
    ticks = []
    client = pf.FallbackClient(Inner(["http_403"]), Transport(fail=True), page_tick=lambda: ticks.append(1))
    assert not client.fetch("https://a.lk/1").ok
    assert ticks == []
