"""A Shopify-feed competitor may use the same Bright Data fallback as our store.

The switch is the existing one: 429, the one permitted retry honoured, the retry
also 429. These tests drive the whole worker with a scripted direct client and a
scripted provider session, so no socket is opened and no credit is spent.

New contract under test:
  * PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY (default off) makes every Shopify-feed
    store eligible; with it off the HOSTS allowlist behaves exactly as before;
  * a competitor may spend only while remaining credits > the reserve
    (PRODUCT_INTEL_BRIGHTDATA_COMPETITOR_RESERVE, default 500); our own store
    may spend up to the ceiling;
  * a non-Shopify route never builds the fallback;
  * the ceiling/page-cap/cursor rules are unchanged.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone

import pytest

from product_intel import brightdata_fallback, worker
from product_intel.polite_http import FetchResult
from tests.product_intel_fake_db import FakeDb

FEED_HOST = "u71ajc-11.myshopify.com"
COMPETITOR_HOST = "shop1.lk"
API_KEY = "bd-test-key"
DATASET_ID = "ds-test-1"


# --------------------------------------------------------------- fixtures ----


@pytest.fixture(autouse=True)
def _brightdata_env(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ENABLED", "true")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_HOSTS", FEED_HOST)
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MONTHLY_CEILING", "4500")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MAX_PAGES_PER_STORE", "40")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_DIRECT_BLOCKED_HOURS", "24")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_SPACING_SEC", "1.5")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_TIMEOUT_SEC", "120")
    monkeypatch.setenv("BRIGHTDATA_API_KEY", API_KEY)
    monkeypatch.setenv("BRIGHTDATA_FETCH_DATASET_ID", DATASET_ID)
    # The feature under test is OFF unless a test turns it on.
    monkeypatch.delenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", raising=False)
    monkeypatch.delenv("PRODUCT_INTEL_BRIGHTDATA_COMPETITOR_RESERVE", raising=False)


@pytest.fixture(autouse=True)
def _no_shutdown():
    worker.SHUTDOWN.clear()
    yield
    worker.SHUTDOWN.clear()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _month_key() -> str:
    return brightdata_fallback.utc_month_key()


def _store(is_own: bool, *, route: str | None = None) -> dict:
    return {
        "id": "s1",
        "domain": "cosmetics.lk" if is_own else "shop1.lk",
        "display_name": "Cosmetics.lk" if is_own else "Shop 1",
        "is_own": is_own,
        "platform": "shopify" if (route or "").startswith("shopify") or is_own else "woocommerce",
        "extraction_route": route
        or ("shopify_feed_country_lk" if is_own else "shopify_feed"),
        "base_url": f"https://{FEED_HOST if is_own else COMPETITOR_HOST}",
        "feed_origin": f"https://{FEED_HOST if is_own else COMPETITOR_HOST}",
        "brand_source": "vendor",
        "stock_source": "country_lk_feed" if is_own else "feed",
        "is_enabled": True,
    }


def _scan(scan_id: str = "scan-1", **overrides) -> dict:
    row = {
        "id": scan_id,
        "mode": "full_catalogue",
        "scope": "full_catalogue",
        "status": "queued",
        "stop_requested_at": None,
    }
    row.update(overrides)
    return row


def _job(job_id: str = "j1", scan_id: str = "scan-1") -> dict:
    return {
        "id": job_id,
        "scan_id": scan_id,
        "store_id": "s1",
        "status": "running",
        "worker_id": "worker-1",
        "soft_deadline_sec": 3600,
    }


def _store_scan(scan_id: str, status: str = "queued", **overrides) -> dict:
    row = {
        "id": f"ss-{scan_id}",
        "scan_id": scan_id,
        "store_id": "s1",
        "status": status,
        "scope": "full_catalogue",
        "records_read": 0,
        "errors": [],
    }
    row.update(overrides)
    return row


def _checkpoint(**overrides) -> dict:
    row = {
        "id": "cp-1",
        "store_id": "s1",
        "feed_pass": "plain",
        "next_page": 2,
        "pages_read_total": 1,
        "products_read_total": 2,
        "contributing_scan_ids": ["scan-0"],
        "page_size": 2,
        "feed_host": COMPETITOR_HOST,
        "last_429_at": None,
        "pages_read_before_last_429": None,
        "updated_at": _now_iso(),
    }
    row.update(overrides)
    return row


def _product(index: int) -> dict:
    return {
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


def _reserve_handler(db: FakeDb, params: dict) -> list[dict]:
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


def _db(
    *,
    is_own: bool,
    route: str | None = None,
    baseline_host: str = COMPETITOR_HOST,
    baseline_records: int = 3,
    checkpoint: dict | None = None,
    usage: int | None = None,
    audit_now: bool = False,
) -> FakeDb:
    rows = {
        "product_intel_stores": [_store(is_own, route=route)],
        "product_intel_scans": [_scan("scan-1")],
        "product_intel_scan_jobs": [_job("j1", "scan-1")],
        "product_intel_store_scans": [
            _store_scan(
                "scan-0",
                status="complete",
                records_read=baseline_records,
                finished_at="2026-12-01T00:00:00+00:00",
            ),
            _store_scan("scan-1"),
        ],
        "product_intel_feed_checkpoints": [checkpoint] if checkpoint else [],
        "product_intel_offers": [],
        "product_intel_own_products": [],
        "product_intel_own_variants": [],
        "product_intel_matches": [],
        "product_intel_events": [],
        "product_intel_brightdata_requests": [],
        "product_intel_brightdata_usage": [],
    }
    db = FakeDb(rows)
    db.rpc_handlers[worker.repo.RESERVE_BRIGHTDATA_RPC] = _reserve_handler
    db.rpc_handlers[worker.repo.RECORD_BRIGHTDATA_FAILURE_RPC] = _failure_handler
    if usage is not None:
        db.tables["product_intel_brightdata_usage"] = [
            {
                "month_key": _month_key(),
                "credits_reserved": int(usage),
                "requests": int(usage),
                "failures": 0,
            }
        ]
    if audit_now:
        db.tables["product_intel_brightdata_requests"] = [
            {
                "id": "req-1",
                "month_key": _month_key(),
                "store_id": "s1",
                "scan_id": "scan-0",
                "page": 1,
                "outcome": "ok",
                "reason": None,
                "created_at": _now_iso(),
            }
        ]
    return db


# ------------------------------------------------------- scripted sessions ---


def _blocked(status: int, *, retries: int = 0, error_class: str | None = None, **fields) -> FetchResult:
    return FetchResult(
        url="",
        status=status,
        blocked=True,
        error_class=error_class or f"http_{status}",
        error=f"blocked with HTTP {status}",
        retries=retries,
        **fields,
    )


def _rate_limited_after_retry() -> FetchResult:
    return FetchResult(
        url="",
        status=429,
        blocked=True,
        error_class="http_429",
        error="blocked with HTTP 429 after 1 retries (waited 60s)",
        retries=1,
        rate_limit_wait_sec=60.0,
        retry_after_sec=60.0,
    )


def _cooldown() -> FetchResult:
    return FetchResult(
        url="",
        status=429,
        blocked=True,
        error_class="http_429_cooldown",
        error="host is inside a 429 cooldown of 600s",
        cooldown_wait_sec=600.0,
    )


class _DirectClient:
    def __init__(self, pages: dict[int, object], *, cooldown_sec: float = 0.0):
        self.pages = dict(pages)
        self.calls: list[int] = []
        self.requests_made = 0
        self.rate_limit_events: list = []
        self.cooldown_sec = float(cooldown_sec)

    def set_host_interval_override(self, *_args, **_kwargs):
        return None

    def set_host_retry_limit(self, *_args, **_kwargs):
        return None

    def cooldown_remaining(self, _host):
        return self.cooldown_sec

    def fetch(self, url: str, **_kwargs):
        match = re.search(r"[?&]page=(\d+)", url)
        page = int(match.group(1)) if match else 1
        self.calls.append(page)
        self.requests_made += 1
        value = self.pages.get(page)
        if isinstance(value, FetchResult):
            value.url = url
            return value
        return FetchResult(
            url=url,
            status=200,
            text=json.dumps({"products": list(value or [])}),
            headers={},
        )

    def close(self):
        return None


class _PostResponse:
    def __init__(self, status_code: int, text: str):
        self.status_code = status_code
        self.text = text


class _Provider:
    def __init__(self, pages: dict[int, list[dict]]):
        self.pages = dict(pages)
        self.calls: list[dict] = []

    def post(self, _url, **kwargs):
        self.calls.append(kwargs)
        target = kwargs["json"]["input"][0]["url"]
        match = re.search(r"[?&]page=(\d+)", target)
        page = int(match.group(1)) if match else 1
        products = self.pages.get(page, [])
        return _PostResponse(
            200,
            json.dumps([{"page_html": json.dumps({"products": products})}]),
        )

    def close(self):
        return None


_REAL_TRANSPORT = brightdata_fallback.BrightDataTransport


def _run(
    monkeypatch,
    db: FakeDb,
    *,
    direct_pages: dict[int, object],
    provider_pages: dict[int, list[dict]] | None = None,
    cooldown_sec: float = 0.0,
) -> tuple[_DirectClient, _Provider]:
    direct = _DirectClient(direct_pages, cooldown_sec=cooldown_sec)
    provider = _Provider(provider_pages or {})

    def transport_factory(**kwargs):
        kwargs["session"] = provider
        kwargs["sleep"] = lambda _seconds: None
        return _REAL_TRANSPORT(**kwargs)

    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: direct)
    monkeypatch.setattr(
        worker.brightdata_fallback, "BrightDataTransport", transport_factory
    )
    # The last queued/running job is the one this run owns (tests that add a
    # second scan replace the list).
    job = db.tables["product_intel_scan_jobs"][-1]
    worker.process_job(job["id"], "worker-1", db=db)
    return direct, provider


def _scan_row(db: FakeDb, scan_id: str = "scan-1") -> dict:
    return next(
        row
        for row in db.tables["product_intel_store_scans"]
        if str(row.get("scan_id")) == scan_id
    )


def _job_row(db: FakeDb) -> dict:
    return db.tables["product_intel_scan_jobs"][0]


def _page_pair(start: int) -> list[dict]:
    return [_product(start), _product(start + 1)]


# ------------------------------------------------------------------ tests ----


def test_switch_off_a_competitor_stays_rate_limited(monkeypatch):
    """Default state: the allowlist still excludes competitors, byte for byte."""
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=3)

    direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1), 2: _rate_limited_after_retry()},
    )

    row = _scan_row(db)
    assert row["status"] == "blocked"
    assert row["error_class"] == "http_429"
    assert db.tables["product_intel_feed_checkpoints"][0]["next_page"] == 2
    assert provider.calls == []
    assert "brightdata" not in (_job_row(db).get("details") or {})


def test_switch_on_a_competitor_finishes_via_brightdata(monkeypatch, caplog):
    """429, retry 429, then the provider reads the refused page and the rest."""
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=5)

    with caplog.at_level(logging.INFO, logger="product_intel.extract.shopify"):
        direct, provider = _run(
            monkeypatch,
            db,
            direct_pages={1: _page_pair(1), 2: _rate_limited_after_retry()},
            provider_pages={2: _page_pair(3), 3: [_product(5)]},
        )

    row = _scan_row(db)
    assert row["status"] == "complete", row
    assert len(db.tables["product_intel_offers"]) == 5
    # Page 2 was attempted once directly and retried once on the provider.
    assert row["pages_attempted"] == 3, row
    brightdata = (_job_row(db).get("details") or {}).get("brightdata") or {}
    assert brightdata["credits_reserved"] == 2
    assert brightdata["budget_remaining"] == 4498
    assert brightdata["pages_by_method"] == {"direct": 1, "brightdata_fallback": 2}
    assert len(provider.calls) == 2
    assert direct.calls == [1, 2]
    assert any(
        "bright data fallback" in record.getMessage()
        and "shop1.lk" in record.getMessage()
        and "page=2" in record.getMessage()
        for record in caplog.records
    ), caplog.text


def test_switch_on_a_403_never_switches(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=3)

    _direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1), 2: _blocked(403)},
    )

    assert _scan_row(db)["status"] == "blocked"
    assert provider.calls == []


def test_switch_on_a_cooldown_deferral_never_switches(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=3)

    _direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1), 2: _cooldown()},
    )

    row = _scan_row(db)
    assert row["status"] == "blocked"
    assert row["error_class"] == "http_429_cooldown"
    assert provider.calls == []


def test_switch_on_a_non_shopify_route_never_uses_it(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    db = _db(is_own=False, route="woo_store_api", baseline_records=1)

    def boom(**_kwargs):
        raise AssertionError("the fallback must not be planned for a woo store")

    monkeypatch.setattr(worker.brightdata_fallback, "plan", boom)
    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: _DirectClient({}))
    from product_intel.models import ExtractionResult

    result = ExtractionResult(
        store_domain="shop1.lk",
        route="woo_store_api",
        status="complete",
        scope="full_catalogue",
        offers=[],
        records_read=0,
    )
    monkeypatch.setattr(
        worker.woocommerce, "read_store", lambda *_a, **_k: result
    )
    worker.process_job("j1", "worker-1", db=db)
    assert _scan_row(db)["status"] == "complete"


def test_own_store_is_eligible_even_when_hosts_excludes_it(monkeypatch):
    """The own store keeps its eligibility in both flag states."""
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_HOSTS", "someone-else.lk")
    monkeypatch.delenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", raising=False)
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=True, baseline_records=3)

    _direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1), 2: _rate_limited_after_retry()},
        provider_pages={2: [_product(3)]},
    )

    assert _scan_row(db)["status"] == "complete"
    assert len(provider.calls) == 1


def test_switch_on_a_competitor_with_recent_fallback_starts_on_brightdata(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=3, audit_now=True)

    direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1)},
        provider_pages={1: _page_pair(1), 2: [_product(3)]},
    )

    assert _scan_row(db)["status"] == "complete"
    assert direct.calls == [], "a recent fallback must start on the provider"
    assert len(provider.calls) == 2


def test_switch_on_the_ceiling_mid_scan_is_partial(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MONTHLY_CEILING", "1")
    # No reserve here: this test is about the ceiling, not the own-store reserve.
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_COMPETITOR_RESERVE", "0")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=2, audit_now=True)

    _direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1)},
        provider_pages={1: _page_pair(1), 2: [_product(3)]},
    )

    row = _scan_row(db)
    assert row["status"] == "partial", row
    assert "budget" in str(row.get("note") or "").lower()
    assert db.tables["product_intel_feed_checkpoints"][0]["next_page"] == 2
    assert len(provider.calls) == 1


def test_switch_on_the_competitor_reserve_blocks_but_not_our_store(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_COMPETITOR_RESERVE", "500")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)

    competitor = _db(is_own=False, baseline_records=3, usage=4000)
    _competitor_direct, competitor_provider = _run(
        monkeypatch,
        competitor,
        direct_pages={1: _page_pair(1), 2: _rate_limited_after_retry()},
        provider_pages={2: [_product(3)]},
    )
    row = _scan_row(competitor)
    assert row["status"] == "blocked"
    assert "reserve" in str(row.get("note") or "").lower()
    assert competitor_provider.calls == []
    assert competitor.tables["product_intel_feed_checkpoints"][0]["next_page"] == 2

    own = _db(is_own=True, baseline_records=3, usage=4000)
    _own_direct, provider = _run(
        monkeypatch,
        own,
        direct_pages={1: _page_pair(1), 2: _rate_limited_after_retry()},
        provider_pages={2: [_product(3)]},
    )
    assert _scan_row(own)["status"] == "complete"
    assert len(provider.calls) == 1


def test_a_competitor_that_just_used_brightdata_is_not_deferred_by_the_429_cooldown(
    monkeypatch,
):
    """The provider is a different host: a direct 429 window must not delay it."""
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=3)

    _first_direct, first_provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1), 2: _rate_limited_after_retry()},
        provider_pages={2: [_product(3)]},
    )
    assert _scan_row(db)["status"] == "complete"
    assert len(first_provider.calls) == 1

    # The direct host is still inside a 30-minute 429 window.
    db.tables["product_intel_scans"].append(_scan("scan-2"))
    db.tables["product_intel_scan_jobs"] = [_job("j2", "scan-2")]
    db.tables["product_intel_store_scans"].append(_store_scan("scan-2"))

    direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={},
        provider_pages={1: _page_pair(10), 2: [_product(12)]},
        cooldown_sec=1800.0,
    )

    row = _scan_row(db, "scan-2")
    assert row["status"] == "complete", row
    assert "deferred" not in str(row.get("note") or "")
    assert direct.calls == [], "the cooldown must not send the rescan to the direct host"
    assert len(provider.calls) == 2


def test_the_reserve_counts_the_shared_month_total_and_only_limits_competitors(
    monkeypatch,
):
    """The usage row is the month total, not a per-store figure."""
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    db = _db(is_own=True, usage=4499)
    month = _month_key()
    config = brightdata_fallback.settings()

    own = brightdata_fallback.BrightDataTransport(
        store_id="s1",
        db=db,
        config=config,
        is_own=True,
        session=_Provider({}),
        sleep=lambda _seconds: None,
        month_key=lambda: month,
    )
    # Our own store may spend the last credit of the month.
    assert own.can_spend() is True
    own_spend = worker.repo.reserve_brightdata_credit(
        month, own.reserve_cap, db=db
    )
    assert own_spend["allowed"] is True
    assert own_spend["used"] == 4500

    competitor = brightdata_fallback.BrightDataTransport(
        store_id="s1",
        db=db,
        config=config,
        is_own=False,
        session=_Provider({}),
        sleep=lambda _seconds: None,
        month_key=lambda: month,
    )
    # The same shared total now leaves 0, below the 500 reserve.
    assert competitor.can_spend() is False
    refused = worker.repo.reserve_brightdata_credit(
        month, competitor.reserve_cap, db=db
    )
    assert refused["allowed"] is False
    assert refused["used"] == 4500


def test_switch_on_the_page_cap_still_applies_to_a_competitor(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY", "true")
    monkeypatch.setenv("PRODUCT_INTEL_BRIGHTDATA_MAX_PAGES_PER_STORE", "2")
    monkeypatch.setattr(worker.shopify, "FEED_LIMIT", 2)
    db = _db(is_own=False, baseline_records=4, audit_now=True)

    _direct, provider = _run(
        monkeypatch,
        db,
        direct_pages={1: _page_pair(1)},
        provider_pages={1: _page_pair(1), 2: _page_pair(3)},
    )

    row = _scan_row(db)
    assert row["status"] == "partial"
    assert db.tables["product_intel_feed_checkpoints"][0]["next_page"] == 3
    assert len(provider.calls) == 2
