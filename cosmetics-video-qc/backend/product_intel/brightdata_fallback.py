"""Optional Bright Data transport for a Shopify feed that is rate limiting us.

This is a FALLBACK, not a scraper of its own:

  * it is off unless PRODUCT_INTEL_BRIGHTDATA_ENABLED is true;
  * it only serves our own store and the hostnames listed in
    PRODUCT_INTEL_BRIGHTDATA_HOSTS (default: our own myshopify origin). Turning
    on PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY makes every Shopify-feed competitor
    eligible too; the HOSTS allowlist is then not consulted for them;
  * it is used only after the DIRECT path was refused with 429 twice (the full
    Retry-After honoured in between), or when the store is still inside the
    window that a blocked fallback run opened;
  * one credit is reserved in Supabase BEFORE every request, through the SQL
    function in migration 053, so the monthly ceiling holds across workers;
  * a failed request is never retried and never silently replaced by a direct
    fetch.

The provider returns the Shopify JSON document as a STRING in record["page_html"];
its own HTTP status and headers are not passed through, so the only status this
module can judge is the outer one. Validation therefore checks every layer it can
see and treats anything unexpected as a failed request (the credit is already
spent at that point).

Nothing here logs the API key, the dataset id, the response body or page_html.
Log lines carry the page number, the outcome and the record count only.
"""

from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import parse_qs, urlsplit

import requests

from product_intel import repository as repo
from product_intel.polite_http import SHOPIFY_FEED_MAX_RETRIES, normalise_host

logger = logging.getLogger(__name__)

SCRAPE_ENDPOINT = "https://api.brightdata.com/datasets/v3/scrape"
PROGRESS_ENDPOINT = "https://api.brightdata.com/datasets/v3/progress/{snapshot_id}"
SNAPSHOT_ENDPOINT = "https://api.brightdata.com/datasets/v3/snapshot/{snapshot_id}"

# A 202 means the scrape went async. The documented answer carries a retry-after
# of about 10 s; poll that long by default, and never wait longer than this page's
# own cap. 90 s is far inside every Product Intel job deadline (the smallest is
# 2400 s soft / 3000 s hard in runner.product_intel_job_deadlines).
DEFAULT_SNAPSHOT_POLL_SEC = 10.0
SNAPSHOT_POLL_MAX_WAIT_SEC = 90.0
# Leave this much of the job's soft deadline untouched when a poll wait is
# bounded. The store can then still persist its checkpoint and finish Partial
# instead of being hard-killed mid-write.
SNAPSHOT_DEADLINE_MARGIN_SEC = 15.0

ENABLED_ENV = "PRODUCT_INTEL_BRIGHTDATA_ENABLED"
HOSTS_ENV = "PRODUCT_INTEL_BRIGHTDATA_HOSTS"
ALL_SHOPIFY_ENV = "PRODUCT_INTEL_BRIGHTDATA_ALL_SHOPIFY"
COMPETITOR_RESERVE_ENV = "PRODUCT_INTEL_BRIGHTDATA_COMPETITOR_RESERVE"
CEILING_ENV = "PRODUCT_INTEL_BRIGHTDATA_MONTHLY_CEILING"
MAX_PAGES_ENV = "PRODUCT_INTEL_BRIGHTDATA_MAX_PAGES_PER_STORE"
BLOCKED_HOURS_ENV = "PRODUCT_INTEL_BRIGHTDATA_DIRECT_BLOCKED_HOURS"
SPACING_ENV = "PRODUCT_INTEL_BRIGHTDATA_SPACING_SEC"
TIMEOUT_ENV = "PRODUCT_INTEL_BRIGHTDATA_TIMEOUT_SEC"
API_KEY_ENV = "BRIGHTDATA_API_KEY"
DATASET_ENV = "BRIGHTDATA_FETCH_DATASET_ID"

DEFAULT_HOSTS = ("u71ajc-11.myshopify.com",)
DEFAULT_CEILING = 4500
DEFAULT_COMPETITOR_RESERVE = 500
DEFAULT_MAX_PAGES = 40
DEFAULT_BLOCKED_HOURS = 24.0
DEFAULT_SPACING_SEC = 1.5
DEFAULT_TIMEOUT_SEC = 120.0
# The provider is a paid dependency, not a pacing problem: a 1-2 s gap is enough
# and anything slower just makes the scan miss the stop deadline.
SPACING_MIN_SEC = 1.0
SPACING_MAX_SEC = 2.0

METHOD_DIRECT = "direct"
METHOD_BRIGHTDATA = "brightdata_fallback"

# One explicit reason per failure mode, so a scan row never says "failed" alone.
REASON_BUDGET = "brightdata_budget"
REASON_RESERVE = "brightdata_reserve"
REASON_HTTP = "brightdata_http"
REASON_NETWORK = "brightdata_network"
REASON_RECORDS = "brightdata_records"
REASON_RECORD_ERROR = "brightdata_record_error"
REASON_PAGE_HTML = "brightdata_page_html"
REASON_JSON = "brightdata_json"
REASON_FORMAT = "brightdata_format"
REASON_PAGE_CAP = "brightdata_page_cap"
REASON_STOPPED = "brightdata_stopped"
# A 202 that never becomes a usable snapshot is its own failure mode, never a
# generic HTTP error and never a silent retry.
REASON_SNAPSHOT_TIMEOUT = "brightdata_snapshot_timeout"
REASON_SNAPSHOT_FAILED = "brightdata_snapshot_failed"
REASON_SNAPSHOT_EMPTY = "brightdata_snapshot_empty"

TRIGGER_AFTER_RETRY = "http_429_after_retry"
TRIGGER_RECENT_BLOCK = "direct_blocked_within_window"


def _float_env(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None or not str(raw).strip():
        return float(default)
    try:
        return float(str(raw).strip())
    except ValueError:
        logger.warning("ignoring unparseable %s=%r", name, raw)
        return float(default)


def _int_env(name: str, default: int) -> int:
    return int(_float_env(name, float(default)))


def _bool_env(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None or not str(raw).strip():
        return default
    value = str(raw).strip().lower()
    if value in ("1", "true", "yes", "on"):
        return True
    if value in ("0", "false", "no", "off"):
        return False
    logger.warning("ignoring unparseable %s=%r", name, raw)
    return default


@dataclass(frozen=True)
class Settings:
    enabled: bool
    hosts: tuple[str, ...]
    ceiling: int
    max_pages: int
    blocked_hours: float
    spacing_sec: float
    timeout_sec: float
    api_key: str
    dataset_id: str
    all_shopify: bool = False
    competitor_reserve: int = DEFAULT_COMPETITOR_RESERVE

    @property
    def configured(self) -> bool:
        """Enabled AND able to authenticate. A half-configured feature does nothing."""
        return bool(self.enabled and self.api_key and self.dataset_id)


def settings() -> Settings:
    """The fallback settings, read fresh so a deploy change needs no restart."""
    raw_hosts = os.getenv(HOSTS_ENV)
    if raw_hosts is None or not str(raw_hosts).strip():
        hosts = DEFAULT_HOSTS
    else:
        hosts = tuple(
            host
            for host in (
                normalise_host(part) for part in str(raw_hosts).split(",")
            )
            if host
        )
    spacing = _float_env(SPACING_ENV, DEFAULT_SPACING_SEC)
    return Settings(
        enabled=_bool_env(ENABLED_ENV, False),
        hosts=hosts,
        all_shopify=_bool_env(ALL_SHOPIFY_ENV, False),
        ceiling=max(0, _int_env(CEILING_ENV, DEFAULT_CEILING)),
        competitor_reserve=max(
            0, _int_env(COMPETITOR_RESERVE_ENV, DEFAULT_COMPETITOR_RESERVE)
        ),
        max_pages=max(1, _int_env(MAX_PAGES_ENV, DEFAULT_MAX_PAGES)),
        blocked_hours=max(0.0, _float_env(BLOCKED_HOURS_ENV, DEFAULT_BLOCKED_HOURS)),
        spacing_sec=min(SPACING_MAX_SEC, max(SPACING_MIN_SEC, spacing)),
        timeout_sec=max(1.0, _float_env(TIMEOUT_ENV, DEFAULT_TIMEOUT_SEC)),
        api_key=str(os.getenv(API_KEY_ENV) or "").strip(),
        dataset_id=str(os.getenv(DATASET_ENV) or "").strip(),
    )


def host_allowed(
    host: str,
    config: Settings | None = None,
    *,
    is_own: bool = False,
) -> bool:
    """Whether this store may use the fallback at all.

    Our own store is always eligible (the daily-spend guards still apply). A
    competitor needs either the HOSTS allowlist (default) or the
    ALL_SHOPIFY switch, which makes every Shopify-feed host eligible.
    """
    config = config or settings()
    key = normalise_host(host)
    if not key:
        return False
    if is_own or config.all_shopify:
        return True
    return key in set(config.hosts)


def utc_month_key(moment: datetime | None = None) -> str:
    """The UTC calendar month the budget is spent in: 'YYYY-MM'."""
    value = moment or datetime.now(timezone.utc)
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).strftime("%Y-%m")


def _parse_time(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def within_hours(value: Any, hours: float, *, now: datetime | None = None) -> bool:
    moment = _parse_time(value)
    if moment is None:
        return False
    current = now or datetime.now(timezone.utc)
    return timedelta(0) <= current - moment <= timedelta(hours=max(0.0, float(hours)))


@dataclass(frozen=True)
class Plan:
    """What this store should do before its first request."""

    configured: bool
    # Seconds left on a persisted cooldown that was already active at scan start.
    defer_sec: float | None = None
    start_with_brightdata: bool = False
    direct_blocked_at: str | None = None


def _stored_blocked_at(store_id: str, feed_pass: str, db: Any) -> str | None:
    """The refusal time on the stored cursor, even when the cursor is stale.

    Read through the repository rather than ``feed_checkpoints.load`` on purpose:
    ``load`` hides a stale cursor (the catalogue has moved on, so it cannot be
    resumed), but the fact that DIRECT was refused is still the truth this
    decision needs. Nothing here changes the cursor itself.
    """
    try:
        row = repo.get_feed_checkpoint(store_id, feed_pass, db=db)
    except Exception:  # noqa: BLE001 - a marker read must never fail a scan
        logger.warning("could not read the feed cursor marker", exc_info=True)
        return None
    return (row or {}).get("last_429_at")


def _budget_available(
    config: Settings,
    db: Any,
    moment: datetime,
    *,
    is_own: bool,
) -> bool:
    """Can a competitor spend a credit without eating the own-store reserve?

    Our own store is not limited here; the atomic reservation still enforces the
    ceiling. A competitor needs strictly more than the reserve left.
    """
    if is_own:
        return True
    try:
        used = repo.brightdata_used_credits(utc_month_key(moment), db=db)
    except Exception:  # noqa: BLE001 - an unreadable budget must not spend
        logger.warning("could not read the Bright Data month total", exc_info=True)
        return False
    return (config.ceiling - int(used or 0)) > config.competitor_reserve


def plan(
    *,
    store_id: str,
    feed_pass: str,
    host: str,
    client: Any,
    db: Any = None,
    now: datetime | None = None,
    is_own: bool = False,
) -> Plan:
    """Decide the first transport for this store.

    Order matters:
      1. not configured / not eligible -> direct only, unchanged behaviour;
      2. a store that just finished through the provider starts there again,
         even while the direct host's 429 window is still open: the provider is
         a different host, and waiting for a direct window we will not use is
         just a deferred store;
      3. any other cooldown already running at scan start -> defer, touch
         neither host;
      4. a recent refusal or a recent fallback request -> start on Bright Data;
      5. otherwise -> direct first and switch only after a 429 + 429 retry.
    """
    config = settings()
    if not config.configured or not host_allowed(host, config, is_own=is_own):
        return Plan(configured=False)

    moment = now or datetime.now(timezone.utc)
    blocked_at = _stored_blocked_at(store_id, feed_pass, db)
    recent_block = within_hours(blocked_at, config.blocked_hours, now=moment)
    recent_fallback = False
    try:
        recent_fallback = repo.brightdata_used_recently(
            store_id,
            since_iso=(moment - timedelta(hours=config.blocked_hours)).isoformat(),
            db=db,
        )
    except Exception:  # noqa: BLE001 - the marker is an optimisation, not a gate
        logger.warning("could not read the Bright Data marker", exc_info=True)
        recent_fallback = False

    can_spend = _budget_available(config, db, moment, is_own=is_own)
    if recent_fallback and can_spend:
        return Plan(
            configured=True,
            start_with_brightdata=True,
            direct_blocked_at=str(blocked_at) if blocked_at else None,
        )

    remaining = 0.0
    try:
        remaining = float(client.cooldown_remaining(host) or 0.0)
    except Exception:  # noqa: BLE001 - a cooldown read failure is "no cooldown"
        remaining = 0.0
    if remaining > 0:
        return Plan(configured=True, defer_sec=remaining)

    return Plan(
        configured=True,
        start_with_brightdata=bool(recent_block and can_spend),
        direct_blocked_at=str(blocked_at) if blocked_at else None,
    )


@dataclass
class PageResult:
    products: list[dict] = field(default_factory=list)
    failure: str | None = None
    message: str | None = None
    # Set by ``fetch_document`` only: whatever its validator made of the body.
    document: Any = None


def _country_from_url(url: str) -> str | None:
    """The country the direct URL asked for, so both transports request one market."""
    try:
        values = parse_qs(urlsplit(url).query).get("country") or []
    except ValueError:
        return None
    value = str(values[0] if values else "").strip().upper()
    return value or None


class BrightDataTransport:
    """One store's fallback for one scan.

    It owns the credit reservation, the request, the validation and the audit
    row. Pagination and checkpoints stay in ``shopify.read_feed``: this object
    only answers "give me the products of page N, or tell me why you cannot".
    """

    def __init__(
        self,
        *,
        store_id: str,
        scan_id: str | None = None,
        db: Any = None,
        config: Settings | None = None,
        session: Any = None,
        sleep: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
        stop_check: Callable[[], bool] | None = None,
        month_key: Callable[[], str] | None = None,
        deadline_remaining: Callable[[], float | None] | None = None,
        is_own: bool = False,
    ):
        self.store_id = str(store_id or "")
        self.scan_id = str(scan_id or "") or None
        self.db = db
        self.config = config or settings()
        self.session = session or self._new_session()
        self._sleep = sleep or time.sleep
        self._clock = clock or time.monotonic
        self._stop_check = stop_check
        self._month_key = month_key or utc_month_key
        # The caller's remaining soft deadline. The snapshot wait is bounded by
        # this AND the per-page cap, so it can never eat the hard deadline.
        self._deadline_remaining = deadline_remaining
        self.is_own = bool(is_own)
        # A competitor may never spend into the own-store reserve. The atomic
        # reservation receives this reduced ceiling, so two workers cannot race
        # past it; our own store keeps the full ceiling.
        self.reserve_cap = (
            self.config.ceiling
            if self.is_own
            else max(0, self.config.ceiling - self.config.competitor_reserve)
        )
        self.credits_left: int | None = None

        self.active = False
        self.activated_by: str | None = None
        self.pages: list[dict[str, Any]] = []
        self.pages_by_method: dict[str, int] = {}
        self.pages_attempted = 0
        self.credits_reserved = 0
        self.requests_made = 0
        self.budget: dict[str, Any] | None = None
        self.page_cap_reached = False
        self.failure_reason: str | None = None
        self._last_request_at: float | None = None
        # Set for the length of one ``fetch_document`` call.
        self._decoder: Callable[[str], Any] | None = None
        self._country: str | None = None

    @staticmethod
    def _new_session() -> requests.Session:
        session = requests.Session()
        # Same rule as the polite client: an environment proxy must not silently
        # become the transport for a paid request.
        session.trust_env = False
        return session

    def close(self) -> None:
        close = getattr(self.session, "close", None)
        if callable(close):
            close()

    def activate(self, reason: str) -> None:
        self.active = True
        self.activated_by = reason

    def note_page(self, page: int, method: str) -> None:
        """Record how one successfully read page was retrieved."""
        self.pages.append({"page": max(1, int(page)), "method": method})
        self.pages_by_method[method] = self.pages_by_method.get(method, 0) + 1

    def can_spend(self) -> bool:
        """Whether this store may spend a credit right now.

        Our own store may spend up to the ceiling; the atomic reservation is
        the final guard. A competitor may spend only while more than the reserve
        is left in this UTC month. The month total is shared by every store.
        """
        if self.is_own:
            return True
        try:
            used = repo.brightdata_used_credits(self._month_key(), db=self.db)
        except Exception:  # noqa: BLE001 - an unreadable budget must not spend
            logger.warning("could not read the Bright Data month total", exc_info=True)
            self.credits_left = None
            return False
        self.credits_left = max(0, self.config.ceiling - int(used or 0))
        return self.credits_left > self.config.competitor_reserve

    def spend_refusal_note(self) -> str:
        """Honest wording for a store that was not allowed to start spending."""
        if self.credits_left is None:
            return "Bright Data budget could not be checked"
        if self.credits_left <= 0:
            return "Bright Data monthly budget reached"
        return "Bright Data reserve reached; kept for our own store"

    def can_switch(self, response: Any) -> bool:
        """True only for the one trigger: 429, full wait honoured, retry also 429.

        Timeouts, other 5xx, 403 and a stop never match: ``retries`` only grows
        after a real wait, and the final result only reaches 429 after the single
        permitted retry was refused too.
        """
        if not bool(getattr(response, "blocked", False)):
            return False
        if int(getattr(response, "status", 0) or 0) != 429:
            return False
        if int(getattr(response, "retries", 0) or 0) < SHOPIFY_FEED_MAX_RETRIES:
            return False
        return float(getattr(response, "rate_limit_wait_sec", 0.0) or 0.0) > 0.0

    def summary(self) -> dict[str, Any]:
        budget = self.budget or {}
        used = int(budget.get("used") or 0) if budget else None
        return {
            "pages_by_method": dict(self.pages_by_method),
            "pages": list(self.pages),
            "credits_reserved": int(self.credits_reserved),
            # The real month ceiling, not the reduced competitor cap.
            "budget_remaining": (
                None if used is None else max(0, self.config.ceiling - used)
            ),
            "monthly_ceiling": self.config.ceiling,
            "month_key": budget.get("month_key") or self._month_key(),
            "page_cap_reached": bool(self.page_cap_reached),
            "failure_reason": self.failure_reason,
            "activated_by": self.activated_by,
            "requests": int(self.requests_made),
        }

    # ------------------------------------------------------------ requests ----

    def fetch_document(
        self,
        url: str,
        decode: Callable[[str], Any],
        *,
        country: str = "LK",
    ) -> PageResult:
        """Read one document (not a feed page) through the same paid request path.

        Same reservation, ceiling, reserve, audit and no-retry rules as a feed
        page. ``decode`` is the validator for this body type: it returns the
        document, or None for anything unexpected, which is a failed request and
        never "removed" or "no results".
        """
        self._decoder, self._country = decode, country
        try:
            return self.fetch_page(1, url)
        finally:
            self._decoder, self._country = None, None

    def fetch_page(self, page: int, url: str) -> PageResult:
        """Read one page through the provider. Never raises.

        A stop is honoured BEFORE a request is made; an in-flight call cannot be
        cancelled, so a stop during the request is only observed after it.
        """
        if self._stop_check and self._stop_check():
            return PageResult(
                failure=REASON_STOPPED,
                message="scan stop requested between Bright Data pages",
            )
        if len(self.pages) >= self.config.max_pages:
            self.page_cap_reached = True
            return PageResult(
                failure=REASON_PAGE_CAP,
                message=(
                    f"Bright Data page cap reached "
                    f"({self.config.max_pages} pages per store per scan)"
                ),
            )
        if self._last_request_at is not None:
            self._sleep(self.config.spacing_sec)
            if self._stop_check and self._stop_check():
                return PageResult(
                    failure=REASON_STOPPED,
                    message="scan stop requested between Bright Data pages",
                )

        month = self._month_key()
        try:
            budget = repo.reserve_brightdata_credit(
                month, self.reserve_cap, db=self.db
            )
        except Exception as exc:  # noqa: BLE001 - no reservation, no request
            self.failure_reason = REASON_BUDGET
            logger.warning(
                "bright data budget could not be reserved: %s", type(exc).__name__
            )
            return PageResult(
                failure=REASON_BUDGET,
                message="Bright Data budget could not be reserved; no request was sent",
            )
        self.budget = budget
        if not budget.get("allowed"):
            used = int(budget.get("used") or 0)
            self.credits_left = max(0, self.config.ceiling - used)
            reserve_hit = (
                not self.is_own
                and used >= self.config.ceiling - self.config.competitor_reserve
                and used < self.config.ceiling
            )
            self.failure_reason = REASON_RESERVE if reserve_hit else REASON_BUDGET
            logger.warning(
                "bright data budget refused used=%s ceiling=%s reason=%s",
                used,
                self.config.ceiling,
                self.failure_reason,
            )
            return PageResult(
                failure=self.failure_reason,
                message=(
                    "Bright Data reserve reached; kept for our own store"
                    if reserve_hit
                    else f"Bright Data monthly budget exhausted "
                    f"({used} of {self.config.ceiling} credits)"
                ),
            )
        used = int(budget.get("used") or 0)
        self.credits_left = max(0, self.config.ceiling - used)

        self.credits_reserved += 1
        self.pages_attempted += 1
        self.requests_made += 1
        self._last_request_at = self._clock()
        result = self._request_page(page, url)
        self._audit(page, month, result)
        return result

    def _auth_headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.config.api_key}"}

    def _request_page(self, page: int, url: str) -> PageResult:
        params = {
            "dataset_id": self.config.dataset_id,
            "format": "json",
            "include_errors": "true",
        }
        entry: dict[str, Any] = {"url": url}
        country = self._country or _country_from_url(url)
        if country:
            entry["country"] = country
        try:
            response = self.session.post(
                SCRAPE_ENDPOINT,
                params=params,
                json={"input": [entry]},
                headers=self._auth_headers(),
                timeout=self.config.timeout_sec,
            )
        except requests.RequestException as exc:
            # The exception text can contain the request URL (and therefore the
            # dataset id), so only its class is allowed into the log.
            return self._failed(
                REASON_NETWORK, f"Bright Data request failed ({type(exc).__name__})"
            )
        except Exception as exc:  # noqa: BLE001 - transport boundary
            return self._failed(
                REASON_NETWORK, f"Bright Data request failed ({type(exc).__name__})"
            )

        status = int(getattr(response, "status_code", 0) or 0)
        if status == 202:
            # The scrape did not finish inside Bright Data's one-minute window.
            # The page is not a failure: poll its snapshot, then parse it with
            # exactly the same code as the synchronous 200 response.
            return self._fetch_snapshot(page, response)
        if status != 200:
            return self._failed(
                REASON_HTTP, f"Bright Data answered HTTP {status}"
            )
        return self._parse_records(page, getattr(response, "text", "") or "")

    def _fetch_snapshot(self, page: int, response: Any) -> PageResult:
        try:
            payload = json.loads(getattr(response, "text", "") or "")
        except (TypeError, ValueError):
            return self._failed(
                REASON_RECORDS, "Bright Data 202 response was not JSON"
            )
        snapshot_id = ""
        if isinstance(payload, dict):
            snapshot_id = str(
                payload.get("snapshot_id") or payload.get("snapshotId") or ""
            ).strip()
        if not snapshot_id:
            return self._failed(
                REASON_SNAPSHOT_FAILED,
                "Bright Data accepted the page but returned no snapshot id",
            )
        return self._poll_snapshot(page, snapshot_id)

    def _snapshot_wait_budget(self) -> float:
        """Seconds this page may wait, inside BOTH the cap and the job deadline."""
        budget = float(SNAPSHOT_POLL_MAX_WAIT_SEC)
        if self._deadline_remaining is None:
            return budget
        try:
            remaining = float(self._deadline_remaining())
        except Exception:  # noqa: BLE001 - a broken clock must not spend forever
            return 0.0
        available = remaining - SNAPSHOT_DEADLINE_MARGIN_SEC
        return max(0.0, min(budget, available))

    def _retry_after(self, response: Any) -> float:
        headers = getattr(response, "headers", None) or {}
        try:
            raw = headers.get("retry-after") or headers.get("Retry-After")
        except Exception:  # noqa: BLE001 - a broken header map uses the default
            raw = None
        try:
            value = float(str(raw).strip())
        except (TypeError, ValueError):
            return DEFAULT_SNAPSHOT_POLL_SEC
        return max(0.1, value) if value > 0 else DEFAULT_SNAPSHOT_POLL_SEC

    def _snapshot_state(self, response: Any) -> str:
        try:
            payload = json.loads(getattr(response, "text", "") or "")
        except (TypeError, ValueError):
            return ""
        if not isinstance(payload, dict):
            return ""
        return str(payload.get("status") or payload.get("state") or "").strip().lower()

    def _poll_snapshot(self, page: int, snapshot_id: str) -> PageResult:
        budget = self._snapshot_wait_budget()
        if budget <= 0:
            return self._failed(
                REASON_SNAPSHOT_TIMEOUT,
                "Bright Data snapshot had no time left inside the job deadline",
            )
        deadline = self._clock() + budget

        while True:
            if self._stop_check and self._stop_check():
                return self._failed(
                    REASON_STOPPED,
                    "scan stop requested while waiting for a Bright Data snapshot",
                )
            remaining = deadline - self._clock()
            if remaining <= 0:
                return self._failed(
                    REASON_SNAPSHOT_TIMEOUT,
                    "Bright Data snapshot was not ready before the page deadline",
                )
            # A single GET must not spend the job's close-out margin either.
            request_timeout = max(0.1, min(self.config.timeout_sec, remaining))
            try:
                response = self.session.get(
                    PROGRESS_ENDPOINT.format(snapshot_id=snapshot_id),
                    headers=self._auth_headers(),
                    timeout=request_timeout,
                )
            except requests.RequestException as exc:
                return self._failed(
                    REASON_NETWORK,
                    f"Bright Data progress request failed ({type(exc).__name__})",
                )
            except Exception as exc:  # noqa: BLE001 - transport boundary
                return self._failed(
                    REASON_NETWORK,
                    f"Bright Data progress request failed ({type(exc).__name__})",
                )

            status = int(getattr(response, "status_code", 0) or 0)
            if status != 200:
                return self._failed(
                    REASON_HTTP, f"Bright Data progress answered HTTP {status}"
                )

            state = self._snapshot_state(response)
            if state == "ready":
                return self._download_snapshot(page, snapshot_id, deadline)
            if state in ("failed", "error", "cancelled", "canceled"):
                return self._failed(
                    REASON_SNAPSHOT_FAILED,
                    f"Bright Data snapshot ended {state}",
                )
            if not state:
                return self._failed(
                    REASON_JSON, "Bright Data progress response had no status"
                )

            remaining = deadline - self._clock()
            if remaining <= 0:
                return self._failed(
                    REASON_SNAPSHOT_TIMEOUT,
                    "Bright Data snapshot was not ready before the page deadline",
                )
            self._sleep(min(self._retry_after(response), remaining))

    def _download_snapshot(
        self, page: int, snapshot_id: str, deadline: float
    ) -> PageResult:
        remaining = deadline - self._clock()
        if remaining <= 0:
            return self._failed(
                REASON_SNAPSHOT_TIMEOUT,
                "Bright Data snapshot had no time left to download",
            )
        try:
            response = self.session.get(
                SNAPSHOT_ENDPOINT.format(snapshot_id=snapshot_id),
                params={"format": "json"},
                headers=self._auth_headers(),
                timeout=max(0.1, min(self.config.timeout_sec, remaining)),
            )
        except requests.RequestException as exc:
            return self._failed(
                REASON_NETWORK,
                f"Bright Data snapshot download failed ({type(exc).__name__})",
            )
        except Exception as exc:  # noqa: BLE001 - transport boundary
            return self._failed(
                REASON_NETWORK,
                f"Bright Data snapshot download failed ({type(exc).__name__})",
            )

        status = int(getattr(response, "status_code", 0) or 0)
        if status != 200:
            return self._failed(
                REASON_HTTP,
                f"Bright Data snapshot download answered HTTP {status}",
            )
        return self._parse_records(
            page,
            getattr(response, "text", "") or "",
            empty_reason=REASON_SNAPSHOT_EMPTY,
            empty_message="Bright Data snapshot returned no records",
        )

    def _parse_records(
        self,
        page: int,
        text: str,
        *,
        empty_reason: str = REASON_RECORDS,
        empty_message: str | None = None,
    ) -> PageResult:
        try:
            payload = json.loads(text)
        except (TypeError, ValueError):
            return self._failed(
                REASON_RECORDS, "Bright Data response was not JSON"
            )
        records = payload if isinstance(payload, list) else None
        if not records:
            return self._failed(
                empty_reason,
                empty_message
                or f"Bright Data returned {0 if not records else len(records)} records, expected 1",
            )
        if len(records) != 1:
            return self._failed(
                REASON_RECORDS,
                f"Bright Data returned {len(records)} records, expected 1",
            )
        record = records[0]
        if not isinstance(record, dict):
            return self._failed(
                REASON_RECORDS, "Bright Data returned a record that is not an object"
            )
        if record.get("error"):
            # Truncated and never the full record: the message may name the URL.
            return self._failed(
                REASON_RECORD_ERROR,
                f"Bright Data record error: {str(record.get('error'))[:120]}",
            )
        html = record.get("page_html")
        if not isinstance(html, str) or not html.strip():
            return self._failed(
                REASON_PAGE_HTML, "Bright Data record has no page_html"
            )
        if self._decoder is not None:
            try:
                value = self._decoder(html)
            except Exception:  # noqa: BLE001 - an unreadable body is a failed read
                value = None
            if value is None:
                return self._failed(REASON_FORMAT, "page_html was not the expected body")
            logger.info("bright data outcome=ok document=1")
            return PageResult(document=value)
        try:
            document = json.loads(html)
        except (TypeError, ValueError):
            return self._failed(
                REASON_JSON, "page_html was not valid JSON"
            )
        products = document.get("products") if isinstance(document, dict) else None
        if not isinstance(products, list):
            return self._failed(
                REASON_FORMAT, "page_html has no products list"
            )
        logger.info(
            "bright data page=%d outcome=ok records=%d",
            page,
            len(products),
        )
        return PageResult(products=list(products))

    def _failed(self, reason: str, message: str) -> PageResult:
        self.failure_reason = reason
        logger.warning("bright data outcome=failed reason=%s", reason)
        try:
            repo.record_brightdata_failure(self._month_key(), db=self.db)
        except Exception:  # noqa: BLE001 - telemetry must not hide the failure
            logger.warning("could not record a Bright Data failure", exc_info=True)
        return PageResult(failure=reason, message=message)

    def _audit(self, page: int, month: str, result: PageResult) -> None:
        payload = {
            "month_key": month,
            "store_id": self.store_id or None,
            "scan_id": self.scan_id,
            "page": max(1, int(page)),
            "outcome": "failed" if result.failure else "ok",
            "reason": result.failure,
        }
        try:
            repo.record_brightdata_request(payload, db=self.db)
        except Exception:  # noqa: BLE001 - the request already happened
            logger.warning("could not write the Bright Data audit row", exc_info=True)
