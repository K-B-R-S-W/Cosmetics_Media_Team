"""Bright Data fallback for competitor shops that are read page by page.

Shopify feeds have their own fallback in ``brightdata_fallback`` (429 only). This one
wraps the polite client for WooCommerce and custom shops:

  * every page is tried directly first;
  * a timeout or server error sends that one page through Bright Data, and three in a
    row send the following pages there, with the direct route tried again every
    DIRECT_RETRY_SEC and resumed as soon as the site answers;
  * a 401/403, a challenge page or a long 429 sends the rest of the scan there at once,
    with no retry of the direct route;
  * a path that a readable robots.txt disallows is never fetched, by either route;
  * credits are reserved through ``BrightDataTransport``, so the monthly ceiling and the
    own-store reserve apply, plus a per-shop page cap and a stop after repeated failures.

Off unless PRODUCT_INTEL_BRIGHTDATA_ALL_STORES is true and Bright Data is configured.
"""

from __future__ import annotations

import logging
import time
from collections import Counter
from dataclasses import replace
from typing import Any, Callable
from urllib.parse import urlsplit
from urllib.robotparser import RobotFileParser

from product_intel import brightdata_fallback as bd
from product_intel.polite_http import FetchResult, PoliteHttp, is_challenge_page

logger = logging.getLogger(__name__)

ALL_STORES_ENV = "PRODUCT_INTEL_BRIGHTDATA_ALL_STORES"
MAX_PAGES_ENV = "PRODUCT_INTEL_BRIGHTDATA_MAX_PAGES_PER_SITE"
DEFAULT_MAX_PAGES = 400
TRANSIENT_BEFORE_SWITCH = 3
MAX_PAID_FAILURES_IN_A_ROW = 10
# By time, not by pages: a paid page can take over a minute.
DIRECT_RETRY_SEC = 120.0

_REFUSED = {"http_401", "http_403", "http_429", "http_429_cooldown", "captcha"}
_TRANSIENT = {"network", "read", "http_500", "http_502", "http_503", "http_504"}


def _body(text: str) -> str | None:
    return text if text.strip() and not is_challenge_page(text, 200) else None


class FallbackClient:
    """A ``PoliteHttp`` whose ``fetch`` may finish through Bright Data."""

    def __init__(
        self,
        inner: PoliteHttp,
        transport: Any,
        *,
        clock: Callable[[], float] = time.monotonic,
        page_tick: Callable[[], None] | None = None,
    ):
        self._page_tick = page_tick
        self._inner = inner
        self._transport = transport
        self._clock = clock
        self._sticky = False
        # Set only while the switch was caused by network or server errors.
        self._retry_direct_at: float | None = None
        self._transient = 0
        self.direct_failures: Counter[str] = Counter()
        self._paid_failures = 0
        self.paid_pages = 0
        self._robots: dict[str, RobotFileParser | None] = {}

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    def close(self) -> None:
        self._transport.close()
        self._inner.close()

    def _paid(self, url: str) -> FetchResult | None:
        # Bright Data drops the odd request, so a failed page is tried once more.
        for _attempt in range(2):
            if self._paid_failures >= MAX_PAID_FAILURES_IN_A_ROW or not self._transport.can_spend():
                return None
            page = self._transport.fetch_document(url, _body)
            if not page.failure and page.document is not None:
                break
            if page.failure == bd.REASON_STOPPED:
                return None
            self._paid_failures += 1
        else:
            return None
        self._paid_failures = 0
        self.paid_pages += 1
        text = str(page.document)
        return FetchResult(
            url=url, final_url=url, status=200, text=text, content=text.encode("utf-8", "replace")
        )

    def _tick(self) -> None:
        """A direct response reports itself; a paid page is reported here."""
        if self._page_tick is None:
            return
        try:
            self._page_tick()
        except Exception:  # noqa: BLE001 - progress must never break a read
            logger.warning("page tick failed", exc_info=True)

    def _robots_allow(self, url: str) -> bool:
        """For a site that refused us robots.txt itself: read it through Bright Data."""
        parts = urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}".lower()
        if origin not in self._robots:
            parser = None
            response = self._paid(f"{origin}/robots.txt")
            if response is not None and "<html" not in response.text[:500].lower():
                parser = RobotFileParser()
                parser.parse(response.text.splitlines())
            self._robots[origin] = parser
        parser = self._robots[origin]
        return parser is None or parser.can_fetch(self._inner.user_agent, url)

    def fetch(self, url: str, **kwargs: Any) -> Any:
        probing = self._retry_direct_at is not None and self._clock() >= self._retry_direct_at
        if self._sticky and not probing:
            direct = None
        else:
            direct = self._inner.fetch(url, **kwargs)
            kind = direct.error_class
            if kind == "stopped":
                return direct
            if kind == "robots_disallowed":
                if not self._inner.robots_refused(url):
                    return direct  # a rule in robots.txt, not a block
                self._sticky, self._retry_direct_at = True, None
            elif kind in _REFUSED:
                self._sticky, self._retry_direct_at = True, None
            elif kind in _TRANSIENT:
                self._transient += 1
                if self._transient >= TRANSIENT_BEFORE_SWITCH:
                    self._sticky = True
                    self._retry_direct_at = self._clock() + DIRECT_RETRY_SEC
            else:
                if self._sticky:
                    logger.info("direct reads resumed; the site is answering again")
                self._sticky, self._retry_direct_at, self._transient = False, None, 0
                return direct
            self.direct_failures[str(kind)] += 1
            logger.warning(
                "direct read failed class=%s url=%s error=%s; trying Bright Data",
                kind, url, direct.error,
            )
        if self._robots_allow(url) if (direct is None or direct.error_class == "robots_disallowed") else True:
            paid = self._paid(url)
            if paid is not None:
                self._tick()
                return paid
        if direct is not None and not direct.blocked:
            return direct
        # One page Bright Data could not load is a failed page. The shop only counts as
        # blocked once the fallback itself has given up (failures in a row, cap, ceiling).
        gave_up = self._paid_failures >= MAX_PAID_FAILURES_IN_A_ROW or not self._transport.can_spend()
        if direct is not None and gave_up:
            return direct
        return FetchResult(url=url, error="Bright Data could not read this page", error_class="brightdata", blocked=gave_up)


def wrap(
    client: PoliteHttp,
    store: Any,
    *,
    scan_id: str | None,
    db: Any,
    stop_check: Callable[[], bool] | None = None,
    deadline_remaining: Callable[[], float | None] | None = None,
    page_tick: Callable[[], None] | None = None,
) -> Any:
    """``client`` itself, or the same client with the fallback attached."""
    if store.is_own or str(store.extraction_route or "").startswith("shopify"):
        return client
    if not bd._bool_env(ALL_STORES_ENV, False):
        return client
    config = bd.settings()
    if not config.configured:
        return client
    config = replace(config, max_pages=max(1, bd._int_env(MAX_PAGES_ENV, DEFAULT_MAX_PAGES)))
    transport = bd.BrightDataTransport(
        store_id=store.id,
        scan_id=scan_id,
        db=db,
        config=config,
        stop_check=stop_check,
        deadline_remaining=deadline_remaining,
    )
    return FallbackClient(client, _Capped(transport, config.max_pages), page_tick=page_tick)


class _Capped:
    """The transport, limited to ``max_pages`` paid requests for this shop and scan."""

    def __init__(self, transport: Any, max_pages: int):
        self._transport = transport
        self._max_pages = max_pages

    def can_spend(self) -> bool:
        return self._transport.credits_reserved < self._max_pages and self._transport.can_spend()

    def fetch_document(self, url: str, decode: Callable[[str], Any]) -> Any:
        return self._transport.fetch_document(url, decode)

    def close(self) -> None:
        self._transport.close()


def annotate(client: Any, result: Any) -> None:
    if not isinstance(client, FallbackClient):
        return
    if client.paid_pages:
        result.notes.append(f"retrieved via Bright Data fallback: {client.paid_pages} pages")
    if client.direct_failures:
        counts = ", ".join(f"{kind} x{n}" for kind, n in client.direct_failures.most_common())
        result.notes.append(f"direct read failures: {counts}")
