from __future__ import annotations

import time

import requests

from product_intel.polite_http import (
    RATE_LIMIT_MAX_RETRIES,
    RATE_LIMIT_WAIT_BUDGET_SEC,
    SHOPIFY_FEED_INTERVAL_DEFAULT_SEC,
    PoliteHttp,
    shopify_feed_interval_sec,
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


def _client(
    router,
    *,
    min_interval_sec: float = 0.0,
    robots_enabled: bool = False,
    jitter: float = 1.0,
    stop_check=None,
    wait_tick=None,
    host_cooldowns=None,
):
    clock = FakeClock()
    client = PoliteHttp(
        session=FakeSession(router),
        min_interval_sec=min_interval_sec,
        robots_enabled=robots_enabled,
        # Cooldowns are absolute instants, so the wall clock and the monotonic
        # pacer share one fake timeline here.
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
        jitter=lambda: jitter,
        stop_check=stop_check,
        wait_tick=wait_tick,
        host_cooldowns=host_cooldowns,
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
    assert result.rate_limit_wait_sec == 15.0
    assert result.retry_after_header is None
    assert sum(clock.sleeps) == 15.0
    assert all(step <= 1.0 for step in clock.sleeps)


def test_retry_after_seconds_are_honoured_with_jitter():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "3"}),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        jitter=1.0,
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert result.retries == 1
    assert result.retry_after_header == "3"
    assert result.rate_limit_wait_sec == 4.0
    assert sum(clock.sleeps) == 4.0
    assert all(step <= 1.0 for step in clock.sleeps)


def test_a_sixty_second_retry_after_is_never_waited_less_than_sixty():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "60"}),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        jitter=2.0,
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert result.retries == 1
    assert result.rate_limit_wait_sec >= 60.0
    assert sum(clock.sleeps) >= 60.0
    assert sum(clock.sleeps) == result.rate_limit_wait_sec


def test_retry_after_is_honoured_in_full_and_never_truncated_by_a_cap():
    """A large Retry-After is slept in full; there is no internal ceiling."""
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "600"}),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        jitter=2.0,
    )
    result = client.fetch("https://shop.test/products.json")
    # 600 s is above the old 90 s cap AND above the 150 s budget, so the retry
    # is refused rather than served early: the request must not go out at all.
    assert result.blocked is True
    assert result.retries == 0
    assert result.retry_after_sec == 600.0
    assert clock.sleeps == []


def test_retry_after_http_date_is_parsed():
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
    # A date far in the future is honoured as a real number of seconds, then
    # refused because it cannot fit the wait budget. Nothing is slept.
    assert result.blocked is True
    assert result.retries == 0
    assert result.retry_after_sec is not None
    assert result.retry_after_sec > RATE_LIMIT_WAIT_BUDGET_SEC
    assert clock.sleeps == []


def test_garbage_retry_after_falls_back_to_the_fifteen_then_forty_five_schedule():
    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "soon"})
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.blocked is True
    assert result.retry_after_header == "soon"
    assert result.retry_after_sec is None
    assert sum(clock.sleeps) == 60.0
    assert result.error.startswith("blocked with HTTP 429 after 2 retries")


def test_persistent_429_stops_after_the_retry_limit():
    client, clock = _client(lambda url: FakeResponse(status_code=429, body=b"too many"))
    result = client.fetch("https://shop.test/products.json")
    assert result.blocked is True
    assert result.error_class == "http_429"
    assert result.status == 429
    assert result.retries == RATE_LIMIT_MAX_RETRIES
    assert result.rate_limit_wait_sec == 60.0
    assert sum(clock.sleeps) == 60.0
    assert sum(clock.sleeps) <= RATE_LIMIT_WAIT_BUDGET_SEC
    assert result.error.startswith("blocked with HTTP 429 after 2 retries")


def test_wait_budget_is_shared_by_later_requests_to_the_same_host():
    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "60"}),
        jitter=1.0,
    )
    first = client.fetch("https://shop.test/one")
    assert first.blocked is True
    assert first.retries == RATE_LIMIT_MAX_RETRIES
    assert first.rate_limit_wait_sec == 122.0

    second = client.fetch("https://shop.test/two")
    assert second.blocked is True
    assert second.retries == 0
    assert second.rate_limit_wait_sec == 0.0
    assert second.error.startswith("blocked with HTTP 429 after 0 retries")
    assert "budget exhausted" in second.error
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
    # 15 s of 429 wait, then a 3 s spacing (in 1 s chunks), then 1 s on the
    # other host.
    assert sum(clock.sleeps[:-4]) == 15.0
    assert sum(clock.sleeps[-4:-1]) == 3.0
    assert clock.sleeps[-1] == 1.0


def test_a_429_never_reduces_the_shopify_feed_interval():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, body=b"slow down"),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        min_interval_sec=1.0,
    )
    client.set_host_interval_override("shop.test", SHOPIFY_FEED_INTERVAL_DEFAULT_SEC)
    result = client.fetch("https://shop.test/products.json")
    assert result.ok is True
    assert client._host_interval["shop.test"] >= SHOPIFY_FEED_INTERVAL_DEFAULT_SEC
    assert client._effective_interval("shop.test") == SHOPIFY_FEED_INTERVAL_DEFAULT_SEC


def test_sixteen_requests_at_the_shopify_interval_do_not_spend_the_429_budget():
    client, clock = _client(_router, min_interval_sec=1.0)
    client.set_host_interval_override("shop.test", shopify_feed_interval_sec())
    for _ in range(16):
        assert client.fetch("https://shop.test/a").ok is True
    # Fifteen gaps at 30 s each, and none of it counted as 429 budget.
    assert sum(clock.sleeps) == 15 * shopify_feed_interval_sec()
    assert client._rate_limit_wait == {}


def test_a_stop_during_the_host_spacing_wait_aborts_without_a_request():
    clock = FakeClock()
    session = FakeSession(lambda url: FakeResponse(status_code=200, body=b"ok"))
    client = PoliteHttp(
        session=session,
        min_interval_sec=10.0,
        robots_enabled=False,
        sleep=clock.sleep,
        clock=clock.monotonic,
        stop_check=lambda: len(clock.sleeps) >= 1,
    )
    assert client.fetch("https://shop.test/a").ok is True
    result = client.fetch("https://shop.test/b")
    assert result.blocked is False
    assert result.error_class == "stopped"
    assert clock.sleeps == [1.0]
    assert len(session.calls) == 1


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
    assert sum(clock.sleeps) == 15.0

    denied = client.fetch("https://shop.test/private/page")
    assert denied.error_class == "robots_disallowed"
    assert len(robots_calls) == 2


def test_a_per_host_override_paces_one_host_only():
    client, clock = _client(_router, min_interval_sec=0.01)
    client.set_host_interval_override("shop.test", 2.5)
    client.fetch("https://shop.test/a")
    client.fetch("https://shop.test/b")
    client.fetch("https://other.test/a")
    assert sum(clock.sleeps) == 2.5
    assert all(step <= 1.0 for step in clock.sleeps)


def test_rate_limit_events_carry_the_request_ordinal_and_host_elapsed():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "3"}),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        min_interval_sec=1.0,
        jitter=1.0,
    )
    result = client.fetch("https://shop.test/a")
    assert result.ok is True
    assert len(client.rate_limit_events) == 1
    event = client.rate_limit_events[0]
    assert event["host"] == "shop.test"
    assert event["retry_after_sec"] == 3.0
    assert event["request_ordinal"] == 1
    assert event["host_elapsed_sec"] == 0.0
    assert event["applied"] is True


def test_a_stop_request_aborts_a_long_wait_within_one_chunk():
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "60"}),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        jitter=1.0,
        stop_check=lambda: len(clock.sleeps) >= 1,
    )
    result = client.fetch("https://shop.test/a")
    assert result.blocked is False
    assert result.error_class == "stopped"
    assert result.retries == 0
    assert clock.sleeps == [1.0]
    assert result.rate_limit_wait_sec == 1.0


def test_a_wait_tick_reports_the_remaining_time_during_a_long_wait():
    ticks = []
    client, clock = _client(
        _sequence(
            FakeResponse(status_code=429, headers={"Retry-After": "3"}),
            FakeResponse(status_code=200, body=b"ok"),
        ),
        jitter=1.0,
        wait_tick=ticks.append,
    )
    result = client.fetch("https://shop.test/a")
    assert result.ok is True
    assert len(ticks) == 4
    assert ticks[0]["remaining_sec"] == 3.0
    assert ticks[-1]["remaining_sec"] == 0.0
    assert ticks[-1]["host"] == "shop.test"
    assert ticks[-1]["retry_after_sec"] == 3.0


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
