from __future__ import annotations

import time

import requests

from product_intel.polite_http import (
    RATE_LIMIT_MAX_RETRIES,
    RATE_LIMIT_WAIT_BUDGET_SEC,
    RETRY_AFTER_CAP_SEC,
    PoliteHttp,
)
from tests.product_intel_fake_http import FakeResponse, FakeSession


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def _router(url: str):
    if url.endswith("/robots.txt"):
        return FakeResponse(
            status_code=200,
            body=b"User-agent: *\nDisallow: /private\n",
            headers={"content-type": "text/plain"},
        )
    if url.endswith("/private/page"):
        return FakeResponse(status_code=200, body=b"should not be fetched")
    if url.endswith("/blocked"):
        return FakeResponse(status_code=429, body=b"too many")
    if url.endswith("/403"):
        return FakeResponse(status_code=403, body=b"forbidden")
    if url.endswith("/401"):
        return FakeResponse(status_code=401, body=b"unauthorized")
    if url.endswith("/captcha"):
        return FakeResponse(status_code=200, body=b"Just a moment... verify you are human")
    if url.endswith("/big"):
        return FakeResponse(status_code=200, body=b"0123456789")
    if url.endswith("/error"):
        return requests.ConnectionError("connection reset")
    return FakeResponse(status_code=200, body=b"ok")


def _client(router, *, min_interval_sec: float = 0.0, robots_enabled: bool = False):
    clock = FakeClock()
    client = PoliteHttp(
        session=FakeSession(router),
        min_interval_sec=min_interval_sec,
        robots_enabled=robots_enabled,
        sleep=clock.sleep,
        clock=clock.monotonic,
    )
    return client, clock


def _sequence(*responses):
    pending = list(responses)
    return lambda url: pending.pop(0)


def test_robots_disallow_is_not_fetched_and_is_recorded():
    session = FakeSession(_router)
    client = PoliteHttp(session=session, min_interval_sec=0)
    result = client.fetch("https://shop.test/private/page")
    assert result.blocked is True
    assert result.error_class == "robots_disallowed"
    assert all("/private/page" not in call for call in session.calls)


def test_403_is_blocked_without_retry():
    client, clock = _client(_router)
    result = client.fetch("https://shop.test/403")
    assert result.blocked is True
    assert result.error_class == "http_403"
    assert result.error == "blocked with HTTP 403"
    assert result.retries == 0
    assert clock.sleeps == []
    assert len(client.session.calls) == 1


def test_401_is_blocked_without_retry():
    client, clock = _client(_router)
    result = client.fetch("https://shop.test/401")
    assert result.blocked is True
    assert result.error_class == "http_401"
    assert result.error == "blocked with HTTP 401"
    assert result.retries == 0
    assert clock.sleeps == []
    assert len(client.session.calls) == 1


def test_captcha_page_is_blocked_without_retry():
    client, clock = _client(_router)
    result = client.fetch("https://shop.test/captcha")
    assert result.blocked is True
    assert result.error_class == "captcha"
    assert result.error == "CAPTCHA or challenge page"
    assert result.retries == 0
    assert clock.sleeps == []
    assert len(client.session.calls) == 1


def test_429_then_200_returns_ok_after_one_retry():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, body=b"slow down"),
            FakeResponse(status_code=200, body=b"ok"),
        )
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert result.status == 200
    assert result.retries == 1
    assert result.rate_limit_wait_sec == 5.0
    assert result.retry_after_header is None
    assert clock.sleeps == [5.0]


def test_retry_after_seconds_are_honoured():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "3"}),
            FakeResponse(status_code=200, body=b"ok"),
        )
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert result.retries == 1
    assert result.retry_after_header == "3"
    assert result.rate_limit_wait_sec == 3.0
    assert clock.sleeps == [3.0]


def test_retry_after_above_the_cap_is_clamped():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"retry-after": "999"}),
            FakeResponse(status_code=200, body=b"ok"),
        )
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert result.retry_after_header == "999"
    assert result.rate_limit_wait_sec == RETRY_AFTER_CAP_SEC
    assert clock.sleeps == [RETRY_AFTER_CAP_SEC]


def test_retry_after_http_date_is_parsed_and_clamped():
    client, clock = _client(
        _sequence(
            FakeResponse(
                status_code=429,
                headers={"Retry-After": "Wed, 21 Oct 2099 07:28:00 GMT"},
            ),
            FakeResponse(status_code=200, body=b"ok"),
        )
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert result.rate_limit_wait_sec == RETRY_AFTER_CAP_SEC
    assert clock.sleeps == [RETRY_AFTER_CAP_SEC]


def test_garbage_retry_after_falls_back_to_the_five_then_fifteen_schedule():
    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "soon"})
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.blocked is True
    assert result.retry_after_header == "soon"
    assert clock.sleeps == [5.0, 15.0]
    assert result.error == "blocked with HTTP 429 after 2 retries (waited 20s)"


def test_persistent_429_stops_after_the_retry_limit():
    client, clock = _client(lambda url: FakeResponse(status_code=429, body=b"too many"))
    result = client.fetch("https://shop.test/products.json")
    assert result.blocked is True
    assert result.error_class == "http_429"
    assert result.status == 429
    assert result.retries == RATE_LIMIT_MAX_RETRIES
    assert result.rate_limit_wait_sec == 20.0
    assert clock.sleeps == [5.0, 15.0]
    assert sum(clock.sleeps) <= RATE_LIMIT_WAIT_BUDGET_SEC
    assert result.error == "blocked with HTTP 429 after 2 retries (waited 20s)"


def test_wait_budget_is_shared_by_later_requests_to_the_same_host():
    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "20"})
    )
    first = client.fetch("https://shop.test/one")
    assert first.blocked is True
    assert first.retries == RATE_LIMIT_MAX_RETRIES
    assert first.rate_limit_wait_sec == 40.0

    second = client.fetch("https://shop.test/two")
    assert second.blocked is True
    assert second.retries == 0
    assert second.rate_limit_wait_sec == 0.0
    assert second.error == "blocked with HTTP 429 after 0 retries (waited 0s)"
    assert sum(clock.sleeps) <= RATE_LIMIT_WAIT_BUDGET_SEC


def test_a_429_widens_that_host_to_three_seconds_and_leaves_other_hosts_alone():
    calls = {"one": 0}

    def router(url):
        if url.endswith("/one") and calls["one"] == 0:
            calls["one"] += 1
            return FakeResponse(status_code=429, body=b"slow down")
        return FakeResponse(status_code=200, body=b"ok")

    client, clock = _client(router, min_interval_sec=1.0)
    assert client.fetch("https://shop.test/one").ok is True
    assert client.fetch("https://shop.test/two").ok is True
    assert client.fetch("https://other.test/x").ok is True
    assert client.fetch("https://other.test/y").ok is True
    assert clock.sleeps == [5.0, 3.0, 1.0]


def test_normal_200_has_no_retry_sleep_and_only_the_base_spacing():
    client, clock = _client(_router, min_interval_sec=1.0)
    first = client.fetch("https://shop.test/a")
    second = client.fetch("https://shop.test/b")
    assert first.ok is True
    assert second.ok is True
    assert first.retries == 0
    assert second.retries == 0
    assert first.rate_limit_wait_sec == 0.0
    assert clock.sleeps == [1.0]


def test_robots_txt_429_then_200_is_parsed_normally():
    robots_calls = []

    def router(url):
        if url.endswith("/robots.txt"):
            robots_calls.append(url)
            if len(robots_calls) == 1:
                return FakeResponse(status_code=429, body=b"slow down")
            return FakeResponse(
                status_code=200,
                body=b"User-agent: *\nDisallow: /private\n",
            )
        return FakeResponse(status_code=200, body=b"ok")

    clock = FakeClock()
    client = PoliteHttp(
        session=FakeSession(router),
        min_interval_sec=0,
        sleep=clock.sleep,
        clock=clock.monotonic,
    )
    result = client.fetch("https://shop.test/products")
    assert result.ok is True
    assert len(robots_calls) == 2
    assert clock.sleeps == [5.0, 3.0]

    denied = client.fetch("https://shop.test/private/page")
    assert denied.error_class == "robots_disallowed"
    assert len(robots_calls) == 2


def test_large_body_is_truncated_at_the_cap():
    client = PoliteHttp(session=FakeSession(_router), min_interval_sec=0)
    result = client.fetch("https://shop.test/big", cap=5)
    assert result.ok is True
    assert result.truncated is True
    assert result.content == b"01234"


def test_network_error_is_an_explicit_failure():
    client = PoliteHttp(session=FakeSession(_router), min_interval_sec=0)
    result = client.fetch("https://shop.test/error")
    assert result.ok is False
    assert result.error_class == "network"


def test_one_request_per_second_default_is_enforced_per_host():
    session = FakeSession(_router)
    client = PoliteHttp(session=session, min_interval_sec=0.05, robots_enabled=False)
    started = time.monotonic()
    client.fetch("https://shop.test/a")
    client.fetch("https://shop.test/b")
    assert time.monotonic() - started >= 0.04


def test_different_hosts_are_not_throttled_by_each_other():
    session = FakeSession(_router)
    client = PoliteHttp(session=session, min_interval_sec=0.2, robots_enabled=False)
    started = time.monotonic()
    client.fetch("https://a.test/x")
    client.fetch("https://b.test/x")
    assert time.monotonic() - started < 0.2


def test_robots_401_or_403_denies_everything():
    def router(url):
        if url.endswith("/robots.txt"):
            return FakeResponse(status_code=403, body=b"")
        return FakeResponse(status_code=200, body=b"ok")

    client = PoliteHttp(session=FakeSession(router), min_interval_sec=0)
    result = client.fetch("https://shop.test/product")
    assert result.blocked is True
    assert result.error_class == "robots_disallowed"
