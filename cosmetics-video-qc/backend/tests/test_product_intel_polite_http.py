from __future__ import annotations

import time

import requests

from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_http import FakeResponse, FakeSession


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
    if url.endswith("/captcha"):
        return FakeResponse(status_code=200, body=b"Just a moment... verify you are human")
    if url.endswith("/big"):
        return FakeResponse(status_code=200, body=b"0123456789")
    if url.endswith("/error"):
        return requests.ConnectionError("connection reset")
    return FakeResponse(status_code=200, body=b"ok")


def test_robots_disallow_is_not_fetched_and_is_recorded():
    session = FakeSession(_router)
    client = PoliteHttp(session=session, min_interval_sec=0)
    result = client.fetch("https://shop.test/private/page")
    assert result.blocked is True
    assert result.error_class == "robots_disallowed"
    assert all("/private/page" not in call for call in session.calls)


def test_403_and_429_are_blocked():
    client = PoliteHttp(session=FakeSession(_router), min_interval_sec=0)
    result = client.fetch("https://shop.test/blocked")
    assert result.blocked is True
    assert result.error_class == "http_429"
    assert result.status == 429


def test_captcha_page_is_blocked():
    client = PoliteHttp(session=FakeSession(_router), min_interval_sec=0)
    result = client.fetch("https://shop.test/captcha")
    assert result.blocked is True
    assert result.error_class == "captcha"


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
