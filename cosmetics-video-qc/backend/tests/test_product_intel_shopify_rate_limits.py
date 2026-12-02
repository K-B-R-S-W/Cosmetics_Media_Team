"""Conservative Shopify pacing and 429 handling (the 429-after-3-requests fix).

The production scan of our own store answered 429 with ``Retry-After: 60`` on the
third request of a scan that had every page 10 s apart. These tests pin the four
rules that came out of it, using a fake clock and a fake session: no test here
opens a socket, and no test sleeps in real time.

  1. every request to one Shopify hostname is 30 s apart, robots.txt included;
  2. a Retry-After (seconds or HTTP-date) is honoured in full, never truncated,
     and never retried before it expires;
  3. a 429 saves a cooldown that a LATER job still honours, keyed by hostname;
  4. a stop interrupts a wait without another request and without erasing it.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from email.utils import format_datetime

import pytest

from product_intel.extract.shopify import read_feed
from product_intel.host_cooldowns import DbHostCooldownStore, MemoryHostCooldownStore
from product_intel.models import StoreConfig
from product_intel.polite_http import (
    RATE_LIMIT_WAIT_BUDGET_SEC,
    SHOPIFY_FEED_INTERVAL_DEFAULT_SEC,
    SHOPIFY_FEED_MAX_RETRIES,
    PoliteHttp,
    normalise_host,
    shopify_feed_interval_sec,
)
from tests.product_intel_fake_db import FakeDb
from tests.product_intel_fake_http import FakeResponse, FakeSession

FEED_HOST = "u71ajc-11.myshopify.com"


class FakeClock:
    """One timeline for the monotonic pacer, the wall clock and sleep."""

    def __init__(self, start: float = 1_700_000_000.0) -> None:
        self.now = float(start)
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(float(seconds))
        self.now += float(seconds)

    def advance(self, seconds: float) -> None:
        self.now += float(seconds)


def _store(host: str = FEED_HOST, **overrides) -> StoreConfig:
    values = {
        "id": "store-1",
        "domain": "cosmetics.lk",
        "display_name": "Cosmetics.lk",
        "is_own": True,
        "platform": "shopify",
        "extraction_route": "shopify_feed_country_lk",
        "base_url": f"https://{host}",
        "feed_origin": f"https://{host}",
        "brand_source": "vendor",
        "stock_source": "country_lk_feed",
    }
    values.update(overrides)
    return StoreConfig(**values)


def _page(count: int = 1, *, with_products: bool = True) -> bytes:
    products = (
        [
            {
                "id": index,
                "handle": f"product-{index}",
                "title": f"Product {index} 100ml",
                "vendor": "Brand",
                "product_type": "Test",
                "variants": [
                    {
                        "id": index * 10,
                        "title": "Default Title",
                        "price": "1000.00",
                        "compare_at_price": None,
                        "available": True,
                        "sku": f"SKU{index}",
                        "barcode": None,
                    }
                ],
            }
            for index in range(count)
        ]
        if with_products
        else []
    )
    return json.dumps({"products": products}).encode("utf-8")


def _client(
    router,
    *,
    clock: FakeClock | None = None,
    robots_enabled: bool = False,
    min_interval_sec: float = 1.0,
    jitter: float = 0.0,
    stop_check=None,
    host_cooldowns=None,
):
    clock = clock or FakeClock()
    client = PoliteHttp(
        session=FakeSession(router),
        min_interval_sec=min_interval_sec,
        robots_enabled=robots_enabled,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
        jitter=lambda: jitter,
        stop_check=stop_check,
        host_cooldowns=host_cooldowns,
    )
    return client, clock


# ---------------------------------------------------------------- 1. spacing ---


def test_every_shopify_feed_request_is_thirty_seconds_apart():
    calls: list[float] = []
    clock = FakeClock()

    def router(url):
        calls.append(clock.now)
        page = 250 if "page=1" in url or "page=" not in url else 1
        return FakeResponse(status_code=200, body=_page(page))

    client, clock = _client(router, clock=clock)
    result = read_feed(client, _store(), country="LK")

    assert result.status == "complete"
    assert len(calls) == 2
    # The first request defines t0; every later one is at least 30 s after it.
    assert calls[1] - calls[0] >= SHOPIFY_FEED_INTERVAL_DEFAULT_SEC
    assert SHOPIFY_FEED_INTERVAL_DEFAULT_SEC == 30.0


def test_the_thirty_second_interval_applies_to_robots_txt_too():
    """robots.txt is the FIRST request to the host, so it must be paced as well."""
    calls: list[tuple[str, float]] = []
    clock = FakeClock()

    def router(url):
        calls.append((url, clock.now))
        if url.endswith("/robots.txt"):
            return FakeResponse(
                status_code=200,
                body=b"User-agent: *\nDisallow: /private\n",
                headers={"content-type": "text/plain"},
            )
        return FakeResponse(status_code=200, body=_page(1))

    client, clock = _client(router, clock=clock, robots_enabled=True)
    result = read_feed(client, _store(), country="LK")

    assert result.status == "complete"
    robots_at = next(at for url, at in calls if url.endswith("/robots.txt"))
    feed_at = next(at for url, at in calls if "products.json" in url)
    assert feed_at - robots_at >= SHOPIFY_FEED_INTERVAL_DEFAULT_SEC


def test_the_shorter_interval_is_configurable_by_environment(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_SHOPIFY_FEED_INTERVAL_SEC", "45")
    assert shopify_feed_interval_sec() == 45.0

    monkeypatch.setenv("PRODUCT_INTEL_SHOPIFY_FEED_INTERVAL_SEC", "")
    assert shopify_feed_interval_sec() == SHOPIFY_FEED_INTERVAL_DEFAULT_SEC

    monkeypatch.setenv("PRODUCT_INTEL_SHOPIFY_FEED_INTERVAL_SEC", "not-a-number")
    assert shopify_feed_interval_sec() == SHOPIFY_FEED_INTERVAL_DEFAULT_SEC


# ------------------------------------------------------------ 9. other hosts ---


def test_other_hostnames_are_not_delayed_by_the_shopify_interval():
    calls: list[tuple[str, float]] = []
    clock = FakeClock()

    def router(url):
        calls.append((url, clock.now))
        return FakeResponse(status_code=200, body=_page(1))

    client, clock = _client(router, clock=clock)
    read_feed(client, _store(), country="LK")
    client.fetch("https://unrelated.test/products.json")

    shopify_at = [at for url, at in calls if FEED_HOST in url]
    other_at = [at for url, at in calls if "unrelated.test" in url]
    assert shopify_at and other_at
    # The other host answered immediately after the last Shopify request: it
    # inherits nothing from the feed's 30 s pacing.
    assert other_at[0] - shopify_at[-1] < SHOPIFY_FEED_INTERVAL_DEFAULT_SEC


# --------------------------------------------------- 2/3/5. Retry-After rules ---


def test_a_numeric_retry_after_is_respected_and_never_undercut():
    clock = FakeClock()
    sequence = [
        FakeResponse(status_code=429, headers={"Retry-After": "60"}),
        FakeResponse(status_code=200, body=b"ok"),
    ]
    asked_at: list[float] = []

    def router(url):
        asked_at.append(clock.now)
        return sequence.pop(0)

    client, clock = _client(router, clock=clock, jitter=2.5)
    result = client.fetch(f"https://{FEED_HOST}/products.json")

    assert result.ok is True
    assert result.retries == 1
    assert result.retry_after_sec == 60.0
    # The retry waits the full 60 s AND the positive jitter on top of it.
    assert asked_at[1] - asked_at[0] >= 60.0
    assert asked_at[1] - asked_at[0] == pytest.approx(62.5)
    assert all(step <= 1.0 for step in clock.sleeps)


def test_an_http_date_retry_after_is_respected():
    # HTTP-dates have one-second resolution, so anchor the fake wall clock on a
    # whole second and ask for exactly 40 s from it.
    clock = FakeClock(start=1_800_000_000.0)
    future = datetime.fromtimestamp(clock.now + 40, tz=timezone.utc)
    sequence = [
        FakeResponse(status_code=429, headers={"Retry-After": format_datetime(future, usegmt=True)}),
        FakeResponse(status_code=200, body=b"ok"),
    ]
    asked_at: list[float] = []

    def router(url):
        asked_at.append(clock.now)
        return sequence.pop(0)

    client, clock = _client(router, clock=clock, jitter=0.0)
    result = client.fetch(f"https://{FEED_HOST}/products.json")

    assert result.ok is True
    assert result.retry_after_sec == pytest.approx(40.0, abs=0.001)
    assert asked_at[1] - asked_at[0] >= 40.0


def test_the_client_never_retries_before_the_requested_cooldown_expires():
    clock = FakeClock()
    sequence = [
        FakeResponse(status_code=429, headers={"Retry-After": "30"}),
        FakeResponse(status_code=200, body=b"ok"),
    ]
    asked_at: list[float] = []

    def router(url):
        asked_at.append(clock.now)
        return sequence.pop(0)

    client, clock = _client(router, clock=clock, jitter=0.0)
    client.fetch(f"https://{FEED_HOST}/products.json")
    assert len(asked_at) == 2
    assert asked_at[1] - asked_at[0] >= 30.0


def test_a_retry_after_above_the_budget_defers_without_any_second_request():
    clock = FakeClock()
    session = FakeSession(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "600"})
    )
    client = PoliteHttp(
        session=session,
        robots_enabled=False,
        min_interval_sec=0,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
        jitter=lambda: 0.0,
    )
    result = client.fetch(f"https://{FEED_HOST}/products.json")

    assert result.blocked is True
    assert result.error_class == "http_429"
    assert result.retry_after_sec == 600.0
    assert result.retries == 0
    # Nothing was slept and no retry was sent: retrying early is what the
    # server asked us not to do, and sleeping 600 s blows the budget.
    assert clock.sleeps == []
    assert len(session.calls) == 1


# ------------------------------------------- 8. a second 429 stops the scan ---


def test_a_second_429_stops_the_shopify_scan_after_one_retry():
    clock = FakeClock()
    responses = [
        FakeResponse(status_code=200, body=_page(250)),
        FakeResponse(status_code=429, headers={"Retry-After": "20"}),
        FakeResponse(status_code=429, headers={"Retry-After": "20"}),
    ]

    def router(url):
        return responses.pop(0) if responses else FakeResponse(status_code=200, body=_page(0))

    client, clock = _client(router, clock=clock, jitter=0.0)
    result = read_feed(client, _store(), country="LK")

    assert SHOPIFY_FEED_MAX_RETRIES == 1
    assert result.status == "blocked"
    assert result.http_status == 429
    assert result.error_class == "http_429"
    # Page 1 was read and KEPT; page 2 answered 429, was retried exactly once,
    # and the second 429 ended the store's scan.
    assert result.pages_read == 1
    assert len(result.offers) == 250
    assert result.records_read == 250
    assert len(client.session.calls) == 3
    assert any("rate limited" in note for note in result.notes)


# --------------------------------------------- 6. a new job honours the save ---


def test_a_new_job_respects_a_cooldown_saved_by_the_previous_one():
    clock = FakeClock()
    store = MemoryHostCooldownStore()

    def router(url):
        return FakeResponse(status_code=429, headers={"Retry-After": "60"})

    first_client, clock = _client(router, clock=clock, jitter=0.0, host_cooldowns=store)
    first = read_feed(first_client, _store(), country="LK")
    assert first.status == "blocked"
    # The window is saved even though the scan is now blocked.
    assert store.values[normalise_host(FEED_HOST)] > clock.now

    # A brand-new scan, as a new client with a new session: it must not fire a
    # request while the saved window is still open.
    clock.advance(5)
    second_calls: list[str] = []

    def second_router(url):
        second_calls.append(url)
        return FakeResponse(status_code=200, body=_page(1))

    second_client, clock = _client(second_router, clock=clock, host_cooldowns=store)
    second = read_feed(second_client, _store(), country="LK")

    # 5 s of the 60 s window had already passed, so the scan waited the rest.
    assert second.status == "complete"
    assert second_calls, "the deferred scan eventually fetched"
    waited = store.values[normalise_host(FEED_HOST)] - clock.now
    assert waited <= 1.0


def test_the_429_telemetry_reports_the_gap_since_a_previous_scan(caplog):
    """The last 429 may be from an earlier job; the saved row remembers it.

    A per-client map would log "first" on every new scan, which is exactly the
    measurement the telemetry exists to avoid. The cooldown row's updated_at is
    when that window was last extended, so it is the previous refusal's time.
    """
    clock = FakeClock(start=1_800_000_000.0)
    db = FakeDb(
        {
            "product_intel_host_cooldowns": [
                {
                    "host": normalise_host(FEED_HOST),
                    "cooldown_until": datetime.fromtimestamp(
                        clock.now - 60, tz=timezone.utc
                    ).isoformat(),
                    "updated_at": datetime.fromtimestamp(
                        clock.now - 120, tz=timezone.utc
                    ).isoformat(),
                }
            ]
        }
    )
    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "30"}),
        clock=clock,
        jitter=0.0,
        host_cooldowns=DbHostCooldownStore(db),
    )

    with caplog.at_level("WARNING", logger="product_intel.polite_http"):
        result = client.fetch(f"https://{FEED_HOST}/products.json")

    assert result.blocked is True
    lines = [
        record.getMessage()
        for record in caplog.records
        if "429 telemetry" in record.getMessage()
    ]
    assert lines, "the 429 telemetry line must be logged"
    assert "seconds_since_previous_429=120.0" in lines[0]


def test_a_cooldown_longer_than_the_budget_defers_the_new_job_without_a_request():
    clock = FakeClock()
    store = MemoryHostCooldownStore(
        {normalise_host(FEED_HOST): clock.now + RATE_LIMIT_WAIT_BUDGET_SEC + 120}
    )
    calls: list[str] = []

    def router(url):
        calls.append(url)
        return FakeResponse(status_code=200, body=_page(1))

    client, clock = _client(router, clock=clock, host_cooldowns=store)
    result = read_feed(client, _store(), country="LK")

    assert result.status == "blocked"
    assert result.error_class == "http_429_cooldown"
    assert calls == [], "no request may be sent inside a saved cooldown"
    assert not any(url.endswith("/robots.txt") for url in calls)


def test_a_later_longer_retry_after_extends_the_stored_cooldown():
    clock = FakeClock()
    store = MemoryHostCooldownStore()
    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "30"}),
        clock=clock,
        jitter=0.0,
        host_cooldowns=store,
    )
    client.record_cooldown(FEED_HOST, 30)
    short_end = store.values[normalise_host(FEED_HOST)]

    client.record_cooldown(FEED_HOST, 90)
    long_end = store.values[normalise_host(FEED_HOST)]
    assert long_end > short_end

    # A later SHORTER ask must not shorten the window already in place.
    client.record_cooldown(FEED_HOST, 10)
    assert store.values[normalise_host(FEED_HOST)] == long_end


def test_the_cooldown_is_keyed_by_hostname_only():
    clock = FakeClock()
    store = MemoryHostCooldownStore({normalise_host("shop-a.test"): clock.now + 60})

    def router(url):
        return FakeResponse(status_code=200, body=_page(1))

    client, clock = _client(router, clock=clock, host_cooldowns=store)
    result = client.fetch("https://shop-b.test/products.json")

    assert result.ok is True
    assert clock.sleeps == [], "another store's cooldown must not delay this one"


# --------------------------------------- 7. a stop interrupts a wait safely ---


def test_a_stop_request_interrupts_the_wait_without_another_request():
    clock = FakeClock()
    session = FakeSession(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "60"})
    )
    client = PoliteHttp(
        session=session,
        robots_enabled=False,
        min_interval_sec=0,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
        jitter=lambda: 0.0,
        stop_check=lambda: len(clock.sleeps) >= 1,
    )
    result = client.fetch(f"https://{FEED_HOST}/products.json")

    assert result.error_class == "stopped"
    assert result.retries == 0
    assert len(session.calls) == 1
    assert clock.sleeps == [1.0]


def test_a_stop_does_not_erase_the_saved_cooldown():
    clock = FakeClock()
    store = MemoryHostCooldownStore()
    session = FakeSession(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "60"})
    )
    client = PoliteHttp(
        session=session,
        robots_enabled=False,
        min_interval_sec=0,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
        jitter=lambda: 0.0,
        stop_check=lambda: len(clock.sleeps) >= 1,
        host_cooldowns=store,
    )
    result = client.fetch(f"https://{FEED_HOST}/products.json")
    assert result.error_class == "stopped"
    # The window the server asked for is still there, and still in the future.
    end = store.values[normalise_host(FEED_HOST)]
    assert end > clock.now


def test_a_stopped_shopify_scan_is_partial_and_keeps_what_it_read():
    clock = FakeClock()
    responses = [FakeResponse(status_code=200, body=_page(250))]

    def router(url):
        return responses.pop(0) if responses else FakeResponse(status_code=200, body=_page(0))

    client, clock = _client(router, clock=clock, stop_check=lambda: len(clock.sleeps) >= 1)
    result = read_feed(client, _store(), country="LK", stop_requested=None)

    # The stop lands during the 30 s gap before page 2.
    assert result.status == "partial"
    assert result.pages_read == 1
    assert len(result.offers) == 250


# ------------------------------------- 10. partial is never a full catalogue ---


def test_a_two_hundred_and_fifty_product_read_is_not_a_complete_full_scan():
    clock = FakeClock()
    response = FakeResponse(status_code=200, body=_page(250))

    client, clock = _client(lambda url: response, clock=clock)
    result = read_feed(client, _store(), country="LK", page_limit=1)

    # The page was full and pagination stopped at the caller's page limit, so
    # this store must never be reported as a completed full catalogue.
    assert result.status == "partial"
    assert result.is_full_catalogue_complete is False
    assert result.complete is False
    assert len(result.offers) == 250


def test_a_blocked_read_is_not_complete_even_with_products():
    clock = FakeClock()
    responses = [
        FakeResponse(status_code=200, body=_page(250)),
        FakeResponse(status_code=429, headers={"Retry-After": "20"}),
        FakeResponse(status_code=429, headers={"Retry-After": "20"}),
    ]

    client, clock = _client(lambda url: responses.pop(0), clock=clock, jitter=0.0)
    result = read_feed(client, _store(), country="LK")

    assert result.status == "blocked"
    assert result.is_full_catalogue_complete is False
    assert len(result.offers) == 250


def test_a_saved_cooldown_makes_the_store_rate_limited_not_failed():
    """A deferral is a rate limit: the store must not be reported as broken."""
    clock = FakeClock()
    store = MemoryHostCooldownStore(
        {normalise_host(FEED_HOST): clock.now + RATE_LIMIT_WAIT_BUDGET_SEC + 300}
    )
    calls: list[str] = []

    def router(url):
        calls.append(url)
        return FakeResponse(status_code=200, body=_page(1))

    client, clock = _client(router, clock=clock, host_cooldowns=store)
    result = read_feed(client, _store(), country="LK")

    assert result.status == "blocked"
    assert result.error_class == "http_429_cooldown"
    assert result.is_full_catalogue_complete is False
    assert calls == []


# ------------------------- 5. the deadline covers every wait and retry -------


def test_a_rate_limit_wait_is_real_time_and_so_is_charged_to_the_deadline():
    """The deadline is wall-clock, so a 429 wait is inside it by construction.

    JobControl measures ``time.monotonic() - started``; the client sleeps on the
    same wall clock, so a wait can never be free. This pins the accounting the
    worker relies on rather than the worker's own source.
    """
    clock = FakeClock()
    start = clock.now
    responses = [
        FakeResponse(status_code=429, headers={"Retry-After": "60"}),
        FakeResponse(status_code=200, body=_page(1)),
    ]

    def router(url):
        return responses.pop(0) if responses else FakeResponse(status_code=200, body=_page(0))

    client, clock = _client(router, clock=clock, jitter=0.0)
    result = read_feed(client, _store(), country="LK")

    assert result.status == "complete"
    assert client.requests_made == 2
    # The 60 s Retry-After wait is real elapsed time on the same clock the
    # worker's soft deadline reads, so it can never be free.
    assert clock.now - start >= 60.0


def test_a_deadline_stop_interrupts_a_rate_limit_wait_without_retrying():
    """The worker's stop check ends the wait near its deadline, not after it."""
    clock = FakeClock()
    start = clock.now
    deadline = {"at": clock.now + 30.0}
    store = MemoryHostCooldownStore()

    def stop_check() -> bool:
        return clock.now >= deadline["at"]

    client, clock = _client(
        lambda url: FakeResponse(status_code=429, headers={"Retry-After": "120"}),
        clock=clock,
        jitter=0.0,
        stop_check=stop_check,
        host_cooldowns=store,
    )
    result = client.fetch(f"https://{FEED_HOST}/products.json")

    assert result.error_class == "stopped"
    assert result.retries == 0
    assert len(client.session.calls) == 1
    # It stopped at the deadline instead of sleeping the whole 120 s.
    assert clock.now - start <= 60.0

    # A stop during a wait must not erase the window that wait was for.
    assert store.get_until(normalise_host(FEED_HOST)) > clock.now
