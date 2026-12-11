"""Bright Data fallback: triggers, budget, validation, resume and honesty.

Every test here is a fake: a fake requests session for the provider, a fake
Shopify session for the direct path, and the in-memory Supabase client. No test
opens a socket, waits in real time or spends a credit.

The trigger is deliberately narrow, so most of this file proves what must NOT
happen: no switch on a timeout, a 5xx, a 403 or a cooldown; no request outside
the allowlist while ALL_SHOPIFY is off; no request with the enabled flag off;
no silent direct fetch after the provider failed; and never a second Bright
Data call for a failed one. Competitor eligibility and the own-store reserve are
covered in test_product_intel_brightdata_competitors.py.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import pytest

from product_intel import brightdata_fallback, repository as repo, worker
from product_intel.brightdata_fallback import (
    METHOD_BRIGHTDATA,
    METHOD_DIRECT,
    REASON_BUDGET,
    REASON_FORMAT,
    REASON_HTTP,
    REASON_JSON,
    REASON_PAGE_CAP,
    REASON_PAGE_HTML,
    REASON_RECORD_ERROR,
    REASON_RECORDS,
    REASON_SNAPSHOT_EMPTY,
    REASON_SNAPSHOT_FAILED,
    REASON_SNAPSHOT_TIMEOUT,
    REASON_STOPPED,
    BrightDataTransport,
)
from product_intel.extract import shopify
from product_intel.extract.shopify import read_feed
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_db import FakeDb
from tests.product_intel_fake_http import FakeResponse, FakeSession

FEED_HOST = "u71ajc-11.myshopify.com"
FEED_BASE = f"https://{FEED_HOST}"
API_KEY = "bd-test-key"
DATASET_ID = "ds-test-1"
API_KEY_ENV_NAME = "BRIGHTDATA_API_KEY"
DATASET_ENV_NAME = "BRIGHTDATA_FETCH_DATASET_ID"


# --------------------------------------------------------------- fixtures ----


@pytest.fixture(autouse=True)
def _brightdata_env(monkeypatch):
    """Enabled, allowlisted, credentialed: each test narrows what it needs."""
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ENABLED", "true")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_HOSTS", FEED_HOST)
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MONTHLY_CEILING", "4500")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MAX_PAGES_PER_STORE", "40")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_DIRECT_BLOCKED_HOURS", "24")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_SPACING_SEC", "1.5")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_TIMEOUT_SEC", "120")
    monkeypatch.setenv(API_KEY_ENV_NAME, API_KEY)
    monkeypatch.setenv(DATASET_ENV_NAME, DATASET_ID)


class Clock:
    """One timeline for pacing, sleeps and the wall clock."""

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


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _competitor_store(**overrides) -> StoreConfig:
    values = {
        "is_own": False,
        "domain": "shop.test",
        "display_name": "Shop Test",
        "extraction_route": "shopify_feed",
        "base_url": "https://shop.test",
        "feed_origin": "https://shop.test",
        "stock_source": "feed",
    }
    values.update(overrides)
    return _store(**values)


def _store(**overrides) -> StoreConfig:
    values = {
        "id": "store-1",
        "domain": "cosmetics.lk",
        "display_name": "Cosmetics.lk",
        "is_own": True,
        "platform": "shopify",
        "extraction_route": "shopify_feed_country_lk",
        "base_url": FEED_BASE,
        "feed_origin": FEED_BASE,
        "brand_source": "vendor",
        "stock_source": "country_lk_feed",
    }
    values.update(overrides)
    return StoreConfig(**values)


def _product(identifier: int, *, price: str = "1000.00") -> dict:
    return {
        "id": identifier,
        "handle": f"product-{identifier}",
        "title": f"Product {identifier} 100ml",
        "vendor": "Brand",
        "product_type": "Test",
        "variants": [
            {
                "id": identifier * 10,
                "title": "Default Title",
                "price": price,
                "compare_at_price": None,
                "available": True,
                "sku": f"SKU{identifier}",
                "barcode": None,
            }
        ],
    }


def _page(products: list[dict]) -> bytes:
    return json.dumps({"products": products}).encode("utf-8")


def _direct_client(router, *, clock: Clock | None = None, stop_check=None, cooldowns=None):
    clock = clock or Clock()
    return PoliteHttp(
        session=FakeSession(router),
        min_interval_sec=0,
        robots_enabled=False,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
        jitter=lambda: 0.0,
        stop_check=stop_check,
        host_cooldowns=cooldowns,
    )


@dataclass
class PostResponse:
    status_code: int
    text: str = ""
    headers: dict = field(default_factory=dict)


@dataclass
class GetResponse:
    status_code: int
    text: str = ""
    headers: dict = field(default_factory=dict)


class FakeProviderSession:
    """A requests-shaped session for the provider, one scripted answer per call."""

    def __init__(self, answers: list):
        self.answers = list(answers)
        self.calls: list[dict] = []
        self.closed = False

    def post(self, url, **kwargs):
        self.calls.append({"url": url, **kwargs})
        if not self.answers:
            raise AssertionError("unexpected provider request")
        value = self.answers.pop(0)
        if isinstance(value, Exception):
            raise value
        return value

    def close(self):
        self.closed = True


class FakeSnapshotSession(FakeProviderSession):
    """A provider session with the 202 progress/snapshot GETs scripted."""

    def __init__(self, *, post_answers: list, progress_answers: list, snapshot_answers: list | None = None):
        super().__init__(post_answers)
        self.progress_answers = list(progress_answers)
        self.snapshot_answers = list(snapshot_answers or [])
        self.gets: list[dict] = []

    def get(self, url, **kwargs):
        self.gets.append({"url": url, **kwargs})
        answers = (
            self.progress_answers
            if "/progress/" in str(url)
            else self.snapshot_answers
        )
        if not answers:
            raise AssertionError("unexpected provider GET")
        value = answers.pop(0)
        if isinstance(value, Exception):
            raise value
        return value


def _provider_page(products: list[dict]) -> PostResponse:
    return PostResponse(
        status_code=200,
        text=json.dumps([{"page_html": json.dumps({"products": products})}]),
    )


def _reserve_handler(db: FakeDb, params: dict) -> list[dict]:
    """Mirror of migration 053's reserve function, for the in-memory client."""
    month = params["p_month_key"]
    ceiling = int(params["p_ceiling"])
    rows = db.tables.setdefault("product_intel_brightdata_usage", [])
    row = next((item for item in rows if item.get("month_key") == month), None)
    if row is None:
        if ceiling < 1:
            return [{"allowed": False, "used": 0}]
        rows.append(
            {
                "month_key": month,
                "credits_reserved": 1,
                "requests": 1,
                "failures": 0,
            }
        )
        return [{"allowed": True, "used": 1}]
    if int(row["credits_reserved"]) + 1 <= ceiling:
        row["credits_reserved"] = int(row["credits_reserved"]) + 1
        row["requests"] = int(row["requests"]) + 1
        return [{"allowed": True, "used": row["credits_reserved"]}]
    return [{"allowed": False, "used": row["credits_reserved"]}]


def _failure_handler(db: FakeDb, params: dict) -> list[dict]:
    rows = db.tables.setdefault("product_intel_brightdata_usage", [])
    row = next(
        (item for item in rows if item.get("month_key") == params["p_month_key"]),
        None,
    )
    if row is not None:
        row["failures"] = int(row.get("failures") or 0) + 1
    return []


def _db() -> FakeDb:
    db = FakeDb({})
    db.rpc_handlers[repo.RESERVE_BRIGHTDATA_RPC] = _reserve_handler
    db.rpc_handlers[repo.RECORD_BRIGHTDATA_FAILURE_RPC] = _failure_handler
    return db


def _transport(
    db: FakeDb,
    session: FakeProviderSession,
    *,
    config=None,
    stop_check=None,
    clock: Clock | None = None,
    deadline_remaining=None,
):
    return BrightDataTransport(
        store_id="store-1",
        scan_id="scan-1",
        db=db,
        config=config or brightdata_fallback.settings(),
        session=session,
        sleep=clock.sleep if clock else (lambda _seconds: None),
        clock=clock.monotonic if clock else None,
        stop_check=stop_check,
        month_key=lambda: "2026-12",
        deadline_remaining=deadline_remaining,
        # These are the own-store transport tests; competitors are covered in
        # test_product_intel_brightdata_competitors.py.
        is_own=True,
    )


def _always_429(_url):
    return FakeResponse(status_code=429, body=b"", headers={"retry-after": "60"})


# --------------------------------------------------------------- triggers ----


def test_a_429_after_the_permitted_retry_switches_the_same_page_to_the_provider():
    db = _db()
    direct = _direct_client(_always_429)
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)

    result = read_feed(
        direct,
        _store(),
        country="LK",
        checkpoint=lambda info: None,
        fallback=transport,
        fresh_start=True,
    )

    assert result.status == "complete"
    assert transport.activated_by == brightdata_fallback.TRIGGER_AFTER_RETRY
    assert len(provider.calls) == 1
    call = provider.calls[0]
    # The SAME URL the direct path would have used, country included.
    assert call["json"] == {
        "input": [
            {
                "url": f"{FEED_BASE}/products.json?limit=250&page=1&country=LK",
                "country": "LK",
            }
        ]
    }
    assert call["params"]["dataset_id"] == DATASET_ID
    assert call["params"]["format"] == "json"
    assert call["params"]["include_errors"] == "true"
    assert call["headers"] == {"Authorization": f"Bearer {API_KEY}"}
    assert call["timeout"] == 120.0
    # And it is recorded as the fallback, with the credit it spent.
    assert transport.summary()["pages_by_method"] == {METHOD_BRIGHTDATA: 1}
    assert result.retrieval["credits_reserved"] == 1
    assert result.retrieval["budget_remaining"] == 4499
    # Page 1 was attempted directly and then retried on the provider: one page.
    assert result.pages_attempted == 1


def _snapshot_records(products: list[dict]) -> GetResponse:
    return GetResponse(
        200,
        json.dumps([{"page_html": json.dumps({"products": products})}]),
    )


def _run_202(transport, *, country="LK", checkpoint=None, stop_check=None):
    return read_feed(
        _direct_client(lambda _url: None),
        _store(),
        country=country,
        checkpoint=checkpoint,
        stop_requested=stop_check,
        fallback=transport,
        fresh_start=False,
    )


def test_a_202_is_polled_to_ready_and_parsed_like_a_200():
    db = _db()
    clock = Clock()
    provider = FakeSnapshotSession(
        post_answers=[
            PostResponse(
                202,
                json.dumps({"snapshot_id": "snap-1"}),
                {"retry-after": "1"},
            )
        ],
        progress_answers=[
            GetResponse(200, json.dumps({"status": "running"}), {"retry-after": "1"}),
            GetResponse(200, json.dumps({"status": "ready"})),
        ],
        snapshot_answers=[_snapshot_records([_product(1)])],
    )
    transport = _transport(
        db,
        provider,
        clock=clock,
        deadline_remaining=lambda: 300,
    )
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = _run_202(transport)

    assert result.status == "complete"
    assert result.records_read == 1
    assert transport.credits_reserved == 1
    # One page = one credit, already reserved before the 202. The progress and
    # snapshot GETs must not reserve another.
    usage = db.tables["product_intel_brightdata_usage"][0]
    assert usage["credits_reserved"] == 1
    assert usage["requests"] == 1
    # The retry-after header was honoured.
    assert clock.sleeps == [1.0]
    # Three GETs: running, ready, snapshot download.
    assert len(provider.gets) == 3
    assert "/progress/snap-1" in provider.gets[0]["url"]
    assert "/snapshot/snap-1" in provider.gets[2]["url"]
    assert provider.gets[2]["params"] == {"format": "json"}


def test_a_202_that_reports_failed_is_a_distinct_failure():
    db = _db()
    provider = FakeSnapshotSession(
        post_answers=[
            PostResponse(202, json.dumps({"snapshot_id": "snap-2"})),
        ],
        progress_answers=[GetResponse(200, json.dumps({"status": "failed"}))],
    )
    transport = _transport(db, provider, clock=Clock(), deadline_remaining=lambda: 300)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = _run_202(transport)

    assert result.status == "blocked"
    assert result.error_class == REASON_SNAPSHOT_FAILED
    assert transport.failure_reason == REASON_SNAPSHOT_FAILED
    assert db.tables["product_intel_brightdata_usage"][0]["failures"] == 1
    assert transport.credits_reserved == 1


def test_a_202_that_times_out_is_partial_and_keeps_the_checkpoint(monkeypatch):
    """The wait is bounded; the store ends Partial and resumes on this page."""
    monkeypatch.setattr(brightdata_fallback, "SNAPSHOT_POLL_MAX_WAIT_SEC", 5.0)
    db = _db()
    clock = Clock(start=100.0)
    provider = FakeSnapshotSession(
        post_answers=[
            PostResponse(202, json.dumps({"snapshot_id": "snap-3"})),
        ],
        progress_answers=[
            GetResponse(200, json.dumps({"status": "running"}), {"retry-after": "10"}),
            GetResponse(200, json.dumps({"status": "running"}), {"retry-after": "10"}),
        ],
    )
    transport = _transport(
        db,
        provider,
        clock=clock,
        deadline_remaining=lambda: 300,
    )
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)
    saves: list[dict] = []

    result = _run_202(transport, checkpoint=saves.append)

    assert result.status == "partial"
    assert result.error_class == REASON_SNAPSHOT_TIMEOUT
    assert transport.failure_reason == REASON_SNAPSHOT_TIMEOUT
    # The checkpoint points at the page the snapshot never delivered.
    assert saves and saves[-1]["next_page"] == 1
    assert saves[-1]["refused"] is True
    # The wait never ran past the 5 s page cap, let alone the hard deadline.
    assert clock.now - 100.0 == pytest.approx(5.0)
    assert db.tables["product_intel_brightdata_usage"][0]["failures"] == 1
    assert transport.credits_reserved == 1


def test_the_snapshot_wait_keeps_a_margin_before_the_soft_deadline():
    db = _db()
    provider = FakeSnapshotSession(
        post_answers=[],
        progress_answers=[],
    )
    # 10 s left of the soft deadline is inside the 15 s margin: no wait at all.
    transport = _transport(
        db,
        provider,
        clock=Clock(),
        deadline_remaining=lambda: 10,
    )
    assert transport._snapshot_wait_budget() == 0.0

    later = _transport(
        db,
        provider,
        clock=Clock(),
        deadline_remaining=lambda: 50,
    )
    assert later._snapshot_wait_budget() == 35.0


def test_a_stop_during_snapshot_polling_is_honoured():
    db = _db()
    provider = FakeSnapshotSession(
        post_answers=[
            PostResponse(202, json.dumps({"snapshot_id": "snap-4"})),
        ],
        progress_answers=[
            GetResponse(200, json.dumps({"status": "running"}), {"retry-after": "1"}),
        ],
    )
    transport = _transport(
        db,
        provider,
        clock=Clock(),
        deadline_remaining=lambda: 300,
        stop_check=lambda: len(provider.gets) >= 1,
    )
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = _run_202(
        transport,
        stop_check=lambda: len(provider.gets) >= 1,
    )

    assert result.status == "partial"
    assert result.error_class == "stopped"
    assert transport.failure_reason == REASON_STOPPED
    assert transport.credits_reserved == 1


def test_a_202_with_an_empty_snapshot_is_its_own_failure():
    db = _db()
    provider = FakeSnapshotSession(
        post_answers=[
            PostResponse(202, json.dumps({"snapshot_id": "snap-5"})),
        ],
        progress_answers=[GetResponse(200, json.dumps({"status": "ready"}))],
        snapshot_answers=[GetResponse(200, "[]")],
    )
    transport = _transport(db, provider, clock=Clock(), deadline_remaining=lambda: 300)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = _run_202(transport)

    assert result.status == "blocked"
    assert result.error_class == REASON_SNAPSHOT_EMPTY
    assert db.tables["product_intel_brightdata_usage"][0]["failures"] == 1


def test_a_timeout_never_switches_to_the_provider():
    db = _db()
    # A transport failure, not a blocked response: emulate requests raising.
    direct = _direct_client(lambda _url: (_ for _ in ()).throw(_timeout()))
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)

    result = read_feed(direct, _store(), country="LK", fallback=transport)

    assert transport.activated_by is None
    assert provider.calls == []
    assert result.status in ("failed", "partial")
    assert result.error_class == "network"


def _timeout():
    import requests

    return requests.Timeout("timed out")


def test_a_first_429_cleared_by_the_single_retry_never_switches():
    """The trigger needs a SECOND 429; a recovered retry is not a trigger."""
    db = _db()
    provider = FakeProviderSession([_provider_page([_product(99)])])
    transport = _transport(db, provider)
    calls = {"n": 0}

    def router(_url):
        calls["n"] += 1
        if calls["n"] == 1:
            return FakeResponse(
                status_code=429, body=b"", headers={"retry-after": "60"}
            )
        return FakeResponse(status_code=200, body=_page([_product(1)]))

    result = read_feed(
        _direct_client(router), _competitor_store(), fallback=transport
    )

    assert result.status == "complete"
    assert transport.activated_by is None
    assert provider.calls == []
    assert result.pages_attempted == 1


def test_a_5xx_never_switches_to_the_provider():
    db = _db()
    direct = _direct_client(lambda _url: FakeResponse(status_code=503, body=b"down"))
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)

    result = read_feed(direct, _store(), country="LK", fallback=transport)

    assert transport.activated_by is None
    assert provider.calls == []
    assert result.error_class == "http_503"


def test_a_403_never_switches_to_the_provider():
    db = _db()
    direct = _direct_client(lambda _url: FakeResponse(status_code=403, body=b"no"))
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)

    result = read_feed(direct, _store(), country="LK", fallback=transport)

    assert transport.activated_by is None
    assert provider.calls == []
    assert result.status == "blocked"
    assert result.error_class == "http_403"


def test_a_host_outside_the_allowlist_is_never_configured_when_all_shopify_is_off(
    monkeypatch,
):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_HOSTS", "u71ajc-11.myshopify.com")
    monkeypatch.delenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", raising=False)
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="plain",
        host="libertystore.lk",
        client=_FakeCooldownClient(0.0),
        db=_db(),
    )
    assert plan.configured is False


def test_the_all_shopify_flag_makes_every_shopify_competitor_eligible(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="plain",
        host="libertystore.lk",
        client=_FakeCooldownClient(0.0),
        db=_db(),
    )
    assert plan.configured is True
    assert plan.defer_sec is None


def test_the_own_store_is_eligible_even_when_hosts_excludes_it(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_HOSTS", "someone-else.lk")
    monkeypatch.delenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", raising=False)
    own = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=_db(),
        is_own=True,
    )
    competitor = brightdata_fallback.plan(
        store_id="store-2",
        feed_pass="plain",
        host="libertystore.lk",
        client=_FakeCooldownClient(0.0),
        db=_db(),
    )
    assert own.configured is True
    assert competitor.configured is False


def test_the_flag_off_is_never_configured(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ENABLED", "false")
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=_db(),
    )
    assert plan.configured is False
    assert plan.start_with_brightdata is False


def test_missing_credentials_are_never_configured(monkeypatch):
    monkeypatch.delenv(API_KEY_ENV_NAME, raising=False)
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=_db(),
    )
    assert plan.configured is False


class _FakeCooldownClient:
    def __init__(self, remaining: float):
        self.remaining = remaining

    def cooldown_remaining(self, _host):
        return self.remaining


def test_a_cooldown_running_at_scan_start_defers_without_touching_either_host():
    """Blocked with the retry time, cursor kept, no direct and no provider call."""
    db = _db()
    db.tables["product_intel_stores"] = [_store_row()]
    db.tables["product_intel_host_cooldowns"] = [
        {
            "host": FEED_HOST,
            "cooldown_until": (
                datetime.now(timezone.utc) + timedelta(hours=1)
            ).isoformat(),
        }
    ]
    db.tables["product_intel_feed_checkpoints"] = [
        _checkpoint(next_page=4, last_429_at=_now_iso())
    ]

    def _must_not_run(*_args, **_kwargs):
        raise AssertionError("a request was made during an active cooldown")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(shopify, "read_feed", _must_not_run)
        patch.setattr(
            brightdata_fallback,
            "BrightDataTransport",
            lambda **_kwargs: _must_not_run(),
        )
        result = worker.dispatch_extraction(
            {"scope": "full_catalogue", "scan_id": "scan-1", "mode": "full_catalogue"},
            {"id": "scan-1"},
            _store_row(),
            control=_Control(),
            db=db,
        )

    assert result.status == "blocked"
    assert result.error_class == "http_429_cooldown"
    assert result.pages_attempted == 0
    assert result.request_count == 0
    retry_at = datetime.fromisoformat(result.rate_limit["retry_at"])
    assert retry_at > datetime.now(timezone.utc)
    assert any("deferred" in note for note in result.notes)
    # Nothing was read, so the row must not claim a resume either.
    assert not any("resumed from page" in note for note in result.notes)
    # The cursor was neither advanced nor cleared.
    assert db.tables["product_intel_feed_checkpoints"][0]["next_page"] == 4


class _Control:
    reason = None

    def should_stop(self):
        return False


def _store_row(**overrides) -> dict:
    row = {
        "id": "store-1",
        "domain": "cosmetics.lk",
        "display_name": "Cosmetics.lk",
        "is_own": True,
        "platform": "shopify",
        "extraction_route": "shopify_feed_country_lk",
        "base_url": FEED_BASE,
        "feed_origin": FEED_BASE,
        "brand_source": "vendor",
        "stock_source": "country_lk_feed",
        "is_enabled": True,
    }
    row.update(overrides)
    return row


def _checkpoint(**overrides) -> dict:
    row = {
        "id": "cp-1",
        "store_id": "store-1",
        "feed_pass": "country_lk",
        "next_page": 4,
        "pages_read_total": 3,
        "products_read_total": 750,
        "page_size": 250,
        "feed_host": FEED_HOST,
        "last_429_at": None,
        "updated_at": _now_iso(),
    }
    row.update(overrides)
    return row


def test_after_expiry_a_recent_direct_block_starts_on_the_provider():
    db = _db()
    db.tables["product_intel_feed_checkpoints"] = [
        _checkpoint(last_429_at=_now_iso())
    ]
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=db,
    )
    assert plan.configured is True
    assert plan.defer_sec is None
    assert plan.start_with_brightdata is True


def test_an_old_block_tries_direct_first():
    db = _db()
    old = (datetime.now(timezone.utc) - timedelta(hours=48)).isoformat()
    db.tables["product_intel_feed_checkpoints"] = [_checkpoint(last_429_at=old)]
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=db,
    )
    assert plan.start_with_brightdata is False


def test_a_complete_via_the_fallback_survives_the_cleared_cursor_as_a_marker():
    """Complete clears the cursor, so the request audit is the durable marker."""
    db = _db()
    # A finished fallback scan: cursor gone, one store request row left.
    db.tables["product_intel_feed_checkpoints"] = []
    db.tables["product_intel_brightdata_requests"] = [
        {
            "id": "req-1",
            "month_key": "2026-12",
            "store_id": "store-1",
            "scan_id": "scan-1",
            "page": 5,
            "outcome": "ok",
            "created_at": _now_iso(),
        }
    ]
    plan = brightdata_fallback.plan(
        store_id="store-1",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=db,
    )
    assert plan.start_with_brightdata is True
    # A different store is not affected by this store's marker.
    other = brightdata_fallback.plan(
        store_id="store-2",
        feed_pass="country_lk",
        host=FEED_HOST,
        client=_FakeCooldownClient(0.0),
        db=db,
    )
    assert other.start_with_brightdata is False


def test_a_fallback_start_makes_no_direct_request(monkeypatch):
    db = _db()
    direct = _direct_client(lambda _url: (_ for _ in ()).throw(AssertionError("direct used")))
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = read_feed(
        direct,
        _store(),
        country="LK",
        fallback=transport,
        fresh_start=False,
    )

    assert result.status == "complete"
    assert direct.requests_made == 0
    assert len(provider.calls) == 1
    assert transport.activated_by == brightdata_fallback.TRIGGER_RECENT_BLOCK


# ---------------------------------------------------------------- budget -----


def test_the_ceiling_refuses_the_second_reservation_and_sends_nothing():
    db = _db()
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(
        db,
        provider,
        config=brightdata_fallback.Settings(
            enabled=True,
            hosts=(FEED_HOST,),
            ceiling=1,
            max_pages=40,
            blocked_hours=24.0,
            spacing_sec=1.5,
            timeout_sec=120.0,
            api_key=API_KEY,
            dataset_id=DATASET_ID,
        ),
    )

    first = transport.fetch_page(1, f"{FEED_BASE}/products.json?limit=250&page=1")
    second = transport.fetch_page(2, f"{FEED_BASE}/products.json?limit=250&page=2")

    assert first.failure is None
    assert second.failure == REASON_BUDGET
    assert len(provider.calls) == 1
    assert transport.credits_reserved == 1
    usage = db.tables["product_intel_brightdata_usage"][0]
    assert usage["credits_reserved"] == 1
    assert usage["requests"] == 1
    assert transport.summary()["budget_remaining"] == 0


def test_two_reservations_against_the_last_credit_allow_exactly_one():
    """The SQL row lock is what serialises real concurrency; this pins the contract."""
    db = _db()
    db.tables["product_intel_brightdata_usage"] = [
        {"month_key": "2026-12", "credits_reserved": 4499, "requests": 4499, "failures": 0}
    ]
    first = repo.reserve_brightdata_credit("2026-12", 4500, db=db)
    second = repo.reserve_brightdata_credit("2026-12", 4500, db=db)
    assert first["allowed"] is True
    assert first["used"] == 4500
    assert second["allowed"] is False
    assert second["used"] == 4500
    assert second["remaining"] == 0


def test_a_budget_refusal_ends_partial_with_the_reason_budget():
    """The ceiling is a spend guard, not a broken feed: Partial, cursor kept."""
    db = _db()
    db.tables["product_intel_brightdata_usage"] = [
        {"month_key": "2026-12", "credits_reserved": 4500, "requests": 4500, "failures": 0}
    ]
    provider = FakeProviderSession([])
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = read_feed(
        _direct_client(lambda _url: AssertionError("direct used")),
        _store(),
        country="LK",
        fallback=transport,
        fresh_start=False,
    )

    assert result.status == "partial"
    assert result.error_class == REASON_BUDGET
    assert result.retrieval["failure_reason"] == REASON_BUDGET
    assert result.retrieval["credits_reserved"] == 0
    assert any("budget" in note.lower() for note in result.notes)
    assert provider.calls == []


# -------------------------------------------------------------- validation ----


@pytest.mark.parametrize(
    ("answer", "reason"),
    [
        (PostResponse(status_code=500, text="oops"), REASON_HTTP),
        (PostResponse(status_code=200, text="not json"), REASON_RECORDS),
        (PostResponse(status_code=200, text="[]"), REASON_RECORDS),
        (
            PostResponse(
                status_code=200,
                text=json.dumps([{"page_html": "{}"}, {"page_html": "{}"}]),
            ),
            REASON_RECORDS,
        ),
        (PostResponse(status_code=200, text=json.dumps([{}])), REASON_PAGE_HTML),
        (
            PostResponse(status_code=200, text=json.dumps([{"error": "target refused"}])),
            REASON_RECORD_ERROR,
        ),
        (
            PostResponse(
                status_code=200,
                text=json.dumps([{"page_html": "{not json"}]),
            ),
            REASON_JSON,
        ),
        (
            PostResponse(
                status_code=200,
                text=json.dumps([{"page_html": json.dumps({"products": "nope"})}]),
            ),
            REASON_FORMAT,
        ),
        (
            PostResponse(
                status_code=200,
                text=json.dumps([{"page_html": json.dumps({"items": []})}]),
            ),
            REASON_FORMAT,
        ),
    ],
)
def test_every_unusable_answer_costs_one_credit_and_blocks(answer, reason):
    db = _db()
    provider = FakeProviderSession([answer])
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)
    saves: list[dict] = []

    result = read_feed(
        _direct_client(lambda _url: (_ for _ in ()).throw(AssertionError("direct used"))),
        _store(),
        country="LK",
        checkpoint=saves.append,
        fallback=transport,
        fresh_start=False,
    )

    assert result.status == "blocked"
    assert result.error_class == reason
    assert transport.credits_reserved == 1
    assert db.tables["product_intel_brightdata_usage"][0]["credits_reserved"] == 1
    assert db.tables["product_intel_brightdata_usage"][0]["failures"] == 1
    assert db.tables["product_intel_brightdata_requests"][0]["outcome"] == "failed"
    # The refused page stays the cursor, and the catalogue is never completed.
    assert saves and saves[-1]["next_page"] == 1
    assert saves[-1]["refused"] is True
    assert result.pages_read == 0


def test_a_provider_failure_never_falls_back_to_a_direct_request():
    db = _db()
    direct = _direct_client(lambda _url: (_ for _ in ()).throw(AssertionError("direct used")))
    provider = FakeProviderSession([PostResponse(status_code=500, text="down")])
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = read_feed(direct, _store(), country="LK", fallback=transport)

    assert result.status == "blocked"
    assert direct.requests_made == 0
    assert len(provider.calls) == 1


def test_a_failure_is_not_retried():
    db = _db()
    provider = FakeProviderSession(
        [
            PostResponse(status_code=500, text="down"),
            _provider_page([_product(1)]),
        ]
    )
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = read_feed(_direct_client(lambda _url: None), _store(), fallback=transport)

    assert result.status == "blocked"
    assert len(provider.calls) == 1


# ------------------------------------------------------------- page limits ----


def test_the_page_cap_is_partial_with_the_cursor_on_the_unread_page(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MAX_PAGES_PER_STORE", "2")
    db = _db()
    provider = FakeProviderSession(
        [
            _provider_page([_product(index) for index in range(250)]),
            _provider_page([_product(index) for index in range(250, 500)]),
        ]
    )
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)
    saves: list[dict] = []

    result = read_feed(
        _direct_client(lambda _url: None),
        _store(),
        country="LK",
        checkpoint=saves.append,
        fallback=transport,
        fresh_start=False,
    )

    assert result.status == "partial"
    assert result.error_class == REASON_PAGE_CAP
    assert transport.page_cap_reached is True
    assert transport.summary()["pages_by_method"] == {METHOD_BRIGHTDATA: 2}
    assert transport.credits_reserved == 2
    # The cap stopped before page 3 was requested: the cursor points at it.
    assert saves[-1]["next_page"] == 3
    assert saves[-1]["refused"] is False
    assert result.records_read == 500


def test_a_short_page_below_the_cap_completes_normally():
    db = _db()
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = read_feed(_direct_client(lambda _url: None), _store(), fallback=transport)

    assert result.status == "complete"
    assert transport.credits_reserved == 1


def test_a_stop_between_pages_sends_nothing_more(monkeypatch):
    monkeypatch.setattr(shopify, "FEED_LIMIT", 2)
    db = _db()
    provider = FakeProviderSession(
        [
            _provider_page([_product(1), _product(2)]),
            _provider_page([_product(3)]),
        ]
    )

    def stop_check():
        # The first page is allowed; once it has been fetched, stop.
        return len(provider.calls) >= 1

    transport = _transport(db, provider, stop_check=stop_check)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    result = read_feed(
        _direct_client(lambda _url: None),
        _store(),
        stop_requested=stop_check,
        fallback=transport,
        fresh_start=False,
    )

    assert result.status == "partial"
    assert len(provider.calls) == 1
    assert transport.credits_reserved == 1


# ---------------------------------------------------------------- resume -----


def test_a_mixed_resume_has_no_duplicates(monkeypatch):
    monkeypatch.setattr(shopify, "FEED_LIMIT", 2)
    db = _db()
    responses = [
        FakeResponse(status_code=200, body=_page([_product(1), _product(2)])),
        FakeResponse(status_code=429, body=b"", headers={"retry-after": "60"}),
        FakeResponse(status_code=429, body=b"", headers={"retry-after": "60"}),
    ]

    def direct_router(_url):
        return responses.pop(0)

    provider = FakeProviderSession(
        [
            _provider_page([_product(2), _product(3)]),
            _provider_page([_product(4)]),
        ]
    )
    transport = _transport(db, provider)

    result = read_feed(
        _direct_client(direct_router),
        _store(),
        country="LK",
        fallback=transport,
        fresh_start=True,
    )

    ids = [row["external_product_id"] for row in result.offers]
    assert sorted(ids) == ["1", "2", "3", "4"]
    assert len(ids) == len(set(ids))
    assert result.status == "complete"
    assert transport.summary()["pages_by_method"] == {
        METHOD_DIRECT: 1,
        METHOD_BRIGHTDATA: 2,
    }


def test_a_second_page_read_directly_again_is_not_refetched_through_the_provider():
    """The switch is one-way for this scan: it never goes back to direct."""
    db = _db()
    provider = FakeProviderSession([_provider_page([_product(1)])])
    transport = _transport(db, provider)
    transport.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)

    read_feed(_direct_client(lambda _url: None), _store(), fallback=transport)
    assert transport.active is True


# ------------------------------------------------------ empty first page -----


def test_an_empty_page_one_on_a_fresh_scan_is_blocked_and_keeps_no_cursor():
    saves: list[dict] = []
    result = read_feed(
        _direct_client(lambda _url: FakeResponse(status_code=200, body=_page([]))),
        _store(),
        country="LK",
        checkpoint=saves.append,
        fresh_start=True,
    )

    assert result.status == "blocked"
    assert result.error_class == "empty_first_page"
    assert result.pages_read == 0
    assert saves == []


def test_an_empty_page_one_after_a_previous_attempt_is_a_natural_end():
    saves: list[dict] = []
    result = read_feed(
        _direct_client(lambda _url: FakeResponse(status_code=200, body=_page([]))),
        _store(),
        country="LK",
        checkpoint=saves.append,
        start_page=1,
        fresh_start=False,
    )

    assert result.status == "complete"
    assert saves and saves[-1]["next_page"] == 2


def test_an_empty_later_page_is_a_natural_end_even_on_a_fresh_scan(monkeypatch):
    monkeypatch.setattr(shopify, "FEED_LIMIT", 2)
    routes = {
        "page=1": FakeResponse(status_code=200, body=_page([_product(1), _product(2)])),
        "page=2": FakeResponse(status_code=200, body=_page([])),
    }
    saves: list[dict] = []

    def router(url):
        return routes["page=2"] if "page=2" in url else routes["page=1"]

    result = read_feed(
        _direct_client(router),
        _store(),
        country="LK",
        checkpoint=saves.append,
        fresh_start=True,
    )

    assert result.status == "complete"
    assert result.pages_read == 2
    assert saves[-1]["next_page"] == 3


# ------------------------------------------------------------- drift rule ----


def test_the_three_percent_drift_rule_applies_to_a_fallback_assembly():
    db = FakeDb(
        {
            "product_intel_store_scans": [
                {
                    "id": "ss-old",
                    "scan_id": "scan-0",
                    "store_id": "store-1",
                    "status": "complete",
                    "scope": "full_catalogue",
                    "records_read": 1000,
                    "finished_at": "2026-01-01T00:00:00+00:00",
                }
            ]
        }
    )
    from product_intel.models import ExtractionResult

    result = ExtractionResult(store_domain="cosmetics.lk", route="shopify_feed")
    result.status = "complete"
    result.retrieval = {
        "pages_by_method": {METHOD_DIRECT: 1, METHOD_BRIGHTDATA: 4},
        "credits_reserved": 4,
    }

    worker._flag_assembly_drift(result, store_row={"id": "store-1"}, db=db, records=1200)

    assert result.status == "partial"
    assert any("20.0%" in note for note in result.notes)


def test_a_fallback_assembly_within_three_percent_stays_complete():
    db = FakeDb(
        {
            "product_intel_store_scans": [
                {
                    "id": "ss-old",
                    "scan_id": "scan-0",
                    "store_id": "store-1",
                    "status": "complete",
                    "scope": "full_catalogue",
                    "records_read": 1000,
                    "finished_at": "2026-01-01T00:00:00+00:00",
                }
            ]
        }
    )
    from product_intel.models import ExtractionResult

    result = ExtractionResult(store_domain="cosmetics.lk", route="shopify_feed")
    result.status = "complete"
    result.retrieval = {"pages_by_method": {METHOD_BRIGHTDATA: 5}}

    worker._flag_assembly_drift(result, store_row={"id": "store-1"}, db=db, records=1020)

    assert result.status == "complete"


# ---------------------------------------------------------------- secrets ----


def test_the_api_key_and_dataset_never_reach_the_logs(caplog):
    secret_key = "SENTINEL_KEY_1234567890"
    secret_dataset = "SENTINEL_DATASET_0987654321"
    db = _db()
    provider = FakeProviderSession(
        [
            _provider_page([_product(1)]),
            PostResponse(status_code=500, text="down"),
        ]
    )
    transport = BrightDataTransport(
        store_id="store-1",
        scan_id="scan-1",
        db=db,
        config=brightdata_fallback.Settings(
            enabled=True,
            hosts=(FEED_HOST,),
            ceiling=4500,
            max_pages=40,
            blocked_hours=24.0,
            spacing_sec=1.5,
            timeout_sec=120.0,
            api_key=secret_key,
            dataset_id=secret_dataset,
        ),
        session=provider,
        sleep=lambda _seconds: None,
        month_key=lambda: "2026-12",
    )

    with caplog.at_level(logging.DEBUG, logger="product_intel.brightdata_fallback"):
        transport.fetch_page(1, f"{FEED_BASE}/products.json?limit=250&page=1")
        transport.fetch_page(2, f"{FEED_BASE}/products.json?limit=250&page=2")

    assert secret_key not in caplog.text
    assert secret_dataset not in caplog.text
    # The full response and page_html are never logged either.
    assert "page_html" not in caplog.text


# ------------------------------------------------------------ repository -----


def test_reserve_reads_the_row_set_shape():
    db = _db()
    allowed = repo.reserve_brightdata_credit("2026-12", 2, db=db)
    second = repo.reserve_brightdata_credit("2026-12", 2, db=db)
    third = repo.reserve_brightdata_credit("2026-12", 2, db=db)
    assert (allowed["allowed"], allowed["used"], allowed["remaining"]) == (True, 1, 1)
    assert (second["allowed"], second["used"], second["remaining"]) == (True, 2, 0)
    assert (third["allowed"], third["used"], third["remaining"]) == (False, 2, 0)


def test_the_recent_request_marker_is_per_store_and_per_window():
    old = (datetime.now(timezone.utc) - timedelta(hours=30)).isoformat()
    recent = _now_iso()
    db = FakeDb(
        {
            "product_intel_brightdata_requests": [
                {"id": "a", "store_id": "store-1", "scan_id": "s1", "created_at": recent},
                    # A "Check price" read has no scan: it must not count.
                    {"id": "c", "store_id": "store-3", "scan_id": None, "created_at": recent},
                {"id": "b", "store_id": "store-2", "scan_id": "s2", "created_at": old},
            ]
        }
    )
    since = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
    assert repo.brightdata_used_recently("store-1", since_iso=since, db=db) is True
    assert repo.brightdata_used_recently("store-3", since_iso=since, db=db) is False
    assert repo.brightdata_used_recently("store-2", since_iso=since, db=db) is False
    assert repo.brightdata_used_recently("store-3", since_iso=since, db=db) is False
