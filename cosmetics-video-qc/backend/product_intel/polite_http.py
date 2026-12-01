"""Polite HTTP for Product Intel.

Rules (RUN 17, section 3 of the brief):
  * robots.txt is obeyed; a disallowed path is never fetched and is recorded;
  * at most one request per second per host, widened to three seconds for the
    rest of the client's life once that host answers 429; a Shopify feed host
    may be paced more slowly through the per-host override;
  * a descriptive User-Agent;
  * HTTP 429 is retried a bounded number of times, honouring Retry-After plus a
    small jitter, with a per-host wait budget; a Retry-After above the cap is not
    slept on at all, because the cooldown is longer than this client will wait;
  * a hard stop, with no retry, on CAPTCHA, 401 and 403 for that host;
  * no proxies, no evasion.

The client returns explicit outcomes instead of raising for expected network
states, so an extractor can record Blocked / Failed / Partial without guessing.
"""

from __future__ import annotations

import logging
import random
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import requests

logger = logging.getLogger(__name__)

DEFAULT_USER_AGENT = (
    "ProductIntel/1.0 (Cosmetics.lk own-company price research; "
    "polite, 1 request/second/host, obeys robots.txt)"
)
DEFAULT_TIMEOUT_SEC = 30.0
DEFAULT_MAX_BYTES = 6_000_000
BLOCKED_STATUSES = {401, 403, 429}
RATE_LIMIT_MAX_RETRIES = 2
RETRY_AFTER_CAP_SEC = 90.0
RETRY_AFTER_JITTER_MAX_SEC = 3.0
RATE_LIMIT_BACKOFF_SEC = (15.0, 45.0)
RATE_LIMIT_WAIT_BUDGET_SEC = 150.0
RATE_LIMITED_HOST_INTERVAL_SEC = 3.0
# Shopify's products.json is the page that starts the block: on the Fly worker
# page 4 answered 429 at 1 s and 2.5 s spacing, and two full Retry-After waits
# did not recover. The same worker read pages 1-5 fine with a 10 s gap, so the
# feed host is paced at 10 s per request from the start.
SHOPIFY_FEED_INTERVAL_SEC = 10.0
CAPTCHA_MARKERS = (
    "captcha",
    "cf-chl",
    "just a moment",
    "verify you are human",
    "checking your browser",
    "enable javascript and cookies",
)


@dataclass
class FetchResult:
    url: str
    final_url: str | None = None
    status: int | None = None
    headers: dict[str, str] = field(default_factory=dict)
    content: bytes = b""
    text: str = ""
    error: str | None = None
    error_class: str | None = None
    blocked: bool = False
    truncated: bool = False
    elapsed_sec: float = 0.0
    from_robots: bool = False
    retries: int = 0
    rate_limit_wait_sec: float = 0.0
    retry_after_header: str | None = None
    retry_after_sec: float | None = None

    @property
    def ok(self) -> bool:
        return (
            self.status == 200
            and not self.blocked
            and not self.error
        )


def _retry_after_seconds(value: str | None) -> float | None:
    """Retry-After as seconds, unclamped; None when unusable.

    Delta-seconds and an HTTP-date are both accepted. A date in the past is 0.
    The caller decides whether the value fits inside the cap.
    """
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        seconds = float(raw)
    except ValueError:
        try:
            when = parsedate_to_datetime(raw)
        except (TypeError, ValueError):
            return None
        if when is None:
            return None
        if when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        seconds = (when - datetime.now(timezone.utc)).total_seconds()
    return max(0.0, seconds)


class PoliteHttp:
    def __init__(
        self,
        *,
        user_agent: str = DEFAULT_USER_AGENT,
        min_interval_sec: float = 1.0,
        timeout_sec: float = DEFAULT_TIMEOUT_SEC,
        max_bytes: int = DEFAULT_MAX_BYTES,
        robots_enabled: bool = True,
        session: Any = None,
        sleep: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
        jitter: Callable[[], float] | None = None,
        stop_check: Callable[[], bool] | None = None,
        wait_tick: Callable[[dict[str, Any]], None] | None = None,
        request_tick: Callable[[dict[str, Any]], None] | None = None,
        host_interval_overrides: dict[str, float] | None = None,
    ):
        self.user_agent = user_agent
        self.min_interval_sec = max(0.0, float(min_interval_sec))
        self.timeout_sec = float(timeout_sec)
        self.max_bytes = int(max_bytes)
        self.robots_enabled = bool(robots_enabled)
        self.session = session or self._new_session()
        self.requests_made = 0
        self.bytes_read = 0

        self._sleep = sleep or time.sleep
        self._clock = clock or time.monotonic
        self._jitter = jitter or (
            lambda: random.uniform(1.0, RETRY_AFTER_JITTER_MAX_SEC)
        )
        self._stop_check = stop_check
        self._wait_tick = wait_tick
        self._request_tick = request_tick
        self.host_interval_overrides = {
            str(host): max(0.0, float(seconds))
            for host, seconds in dict(host_interval_overrides or {}).items()
        }
        self.rate_limit_events: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._last_request_at: dict[str, float] = {}
        self._host_interval: dict[str, float] = {}
        self._rate_limit_wait: dict[str, float] = {}
        self._host_started_at: dict[str, float] = {}
        self._host_request_count: dict[str, int] = {}
        self._robots: dict[str, tuple[bool, RobotFileParser | None]] = {}

    def set_host_interval_override(self, host: str, seconds: float) -> None:
        self.host_interval_overrides[str(host).lower()] = max(0.0, float(seconds))

    def _new_session(self) -> requests.Session:
        session = requests.Session()
        session.trust_env = False
        session.headers.update(
            {
                "User-Agent": self.user_agent,
                "Accept": "*/*",
                "Accept-Language": "en",
            }
        )
        return session

    def close(self) -> None:
        close = getattr(self.session, "close", None)
        if callable(close):
            close()

    # ------------------------------------------------------------- robots -----

    def _origin(self, url: str) -> str:
        parts = urlsplit(url)
        return f"{parts.scheme}://{parts.netloc}".lower()

    def _robots_for(self, origin: str) -> tuple[bool, RobotFileParser | None]:
        cached = self._robots.get(origin)
        if cached is not None:
            return cached

        robots_url = urljoin(origin + "/", "robots.txt")
        result = self._request(robots_url, cap=512_000)
        if result.status in (401, 403):
            value = (False, None)
        elif result.status in (404, 410) or not result.ok:
            # RFC 9309: unavailable robots means allow; 401/403 above is the
            # documented deny-everything case.
            value = (True, None)
        else:
            parser = RobotFileParser()
            parser.set_url(robots_url)
            parser.parse(result.text.splitlines())
            value = (True, parser)
        self._robots[origin] = value
        return value

    def robots_allowed(self, url: str) -> tuple[bool, str | None]:
        if not self.robots_enabled:
            return True, None
        origin = self._origin(url)
        allow_all, parser = self._robots_for(origin)
        if not allow_all:
            return False, f"robots.txt returned a denial at {origin}"
        if parser is None:
            return True, None
        if parser.can_fetch(self.user_agent, url):
            return True, None
        return False, f"robots.txt disallows {url}"

    # ------------------------------------------------------------ requests ----

    def _effective_interval(self, host: str) -> float:
        return max(
            self.min_interval_sec,
            self.host_interval_overrides.get(host, 0.0),
            self._host_interval.get(host, 0.0),
        )

    def _sleep_with_stop(self, seconds: float) -> bool:
        """Sleep in 1 s chunks; True when the whole wait elapsed.

        Used by the ordinary host spacing, so a stop request ends a 10 s gap
        within about one second without spending it against the 429 budget.
        """
        remaining = max(0.0, float(seconds))
        while remaining > 0:
            if self._stop_check and self._stop_check():
                return False
            step = min(1.0, remaining)
            self._sleep(step)
            remaining -= step
        return True

    def _throttle(self, host: str) -> bool:
        # A zero base interval means "no pacing" (tests and one-off probes). The
        # per-host overrides refine the base; they never introduce pacing by
        # themselves, because that would make min_interval_sec=0 a lie.
        if self.min_interval_sec <= 0:
            return True
        interval = self._effective_interval(host)
        with self._lock:
            now = self._clock()
            last = self._last_request_at.get(host)
            if last is not None:
                wait = interval - (now - last)
                if wait > 0 and not self._sleep_with_stop(wait):
                    return False
                now = self._clock()
            self._last_request_at[host] = now
        return True

    def _sleep_in_chunks(
        self,
        seconds: float,
        *,
        host: str,
        path: str,
        retry_after_sec: float | None,
        request_ordinal: int,
    ) -> bool:
        """Sleep in 1 s chunks; True when the whole wait elapsed.

        A stop request ends the wait within about one second. The optional tick
        lets the worker refresh scan progress during a long cooldown without
        adding a second timer.
        """
        remaining = max(0.0, float(seconds))
        waited = 0.0
        while remaining > 0:
            if self._stop_check and self._stop_check():
                return False
            step = min(1.0, remaining)
            self._sleep(step)
            remaining -= step
            waited += step
            if self._wait_tick:
                try:
                    self._wait_tick(
                        {
                            "host": host,
                            "path": path,
                            "remaining_sec": round(remaining, 3),
                            "waited_sec": round(waited, 3),
                            "retry_after_sec": retry_after_sec,
                            "request_ordinal": request_ordinal,
                        }
                    )
                except Exception:  # noqa: BLE001 - a tick must never break a wait
                    logger.warning("rate limit wait tick failed", exc_info=True)
        return True

    def _request(
        self,
        url: str,
        *,
        cap: int | None = None,
        headers: dict[str, str] | None = None,
    ) -> FetchResult:
        started = self._clock()
        limit = int(cap or self.max_bytes)
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            return FetchResult(
                url=url,
                error="invalid URL",
                error_class="invalid_url",
                elapsed_sec=self._clock() - started,
            )

        host = parts.netloc.lower()
        path = parts.path or "/"
        host_started = self._host_started_at.setdefault(host, started)
        retries = 0
        rate_limit_wait = 0.0
        retry_after_header: str | None = None
        retry_after_sec: float | None = None

        while True:
            if not self._throttle(host):
                return FetchResult(
                    url=url,
                    error="scan stop requested during the host spacing wait",
                    error_class="stopped",
                    retries=retries,
                    rate_limit_wait_sec=rate_limit_wait,
                    retry_after_header=retry_after_header,
                    retry_after_sec=retry_after_sec,
                    elapsed_sec=self._clock() - started,
                )
            self._host_request_count[host] = self._host_request_count.get(host, 0) + 1
            request_ordinal = self._host_request_count[host]
            try:
                response = self.session.get(
                    url,
                    timeout=self.timeout_sec,
                    headers=headers or {},
                    allow_redirects=True,
                    stream=True,
                )
            except requests.RequestException as exc:
                return FetchResult(
                    url=url,
                    error=str(exc)[:300],
                    error_class="network",
                    retries=retries,
                    rate_limit_wait_sec=rate_limit_wait,
                    retry_after_header=retry_after_header,
                    retry_after_sec=retry_after_sec,
                    elapsed_sec=self._clock() - started,
                )
            except Exception as exc:  # noqa: BLE001 - fake/transport boundary
                return FetchResult(
                    url=url,
                    error=str(exc)[:300],
                    error_class="transport",
                    retries=retries,
                    rate_limit_wait_sec=rate_limit_wait,
                    retry_after_header=retry_after_header,
                    retry_after_sec=retry_after_sec,
                    elapsed_sec=self._clock() - started,
                )

            status = int(getattr(response, "status_code", 0) or 0)
            final_url = str(getattr(response, "url", url) or url)
            response_headers = {
                str(key).lower(): str(value)
                for key, value in dict(getattr(response, "headers", {}) or {}).items()
            }

            chunks = []
            total = 0
            truncated = False
            try:
                iterator = response.iter_content(chunk_size=65_536)
                for chunk in iterator:
                    if not chunk:
                        continue
                    remaining = limit - total
                    if len(chunk) > remaining:
                        chunks.append(chunk[:remaining])
                        total += remaining
                        truncated = True
                        break
                    chunks.append(chunk)
                    total += len(chunk)
                    if total >= limit:
                        truncated = True
                        break
            except Exception as exc:  # noqa: BLE001
                return FetchResult(
                    url=url,
                    final_url=final_url,
                    status=status,
                    headers=response_headers,
                    error=str(exc)[:300],
                    error_class="read",
                    retries=retries,
                    rate_limit_wait_sec=rate_limit_wait,
                    retry_after_header=retry_after_header,
                    retry_after_sec=retry_after_sec,
                    elapsed_sec=self._clock() - started,
                )
            finally:
                close = getattr(response, "close", None)
                if callable(close):
                    close()

            content = b"".join(chunks)
            encoding = getattr(response, "encoding", None) or "utf-8"
            try:
                text = content.decode(encoding, errors="replace")
            except (LookupError, TypeError):
                text = content.decode("utf-8", errors="replace")

            self.requests_made += 1
            self.bytes_read += len(content)
            if self._request_tick:
                try:
                    self._request_tick(
                        {
                            "host": host,
                            "path": path,
                            "request_ordinal": request_ordinal,
                            "status": status,
                        }
                    )
                except Exception:  # noqa: BLE001 - a tick must never break a read
                    logger.warning("request tick failed", exc_info=True)

            result = FetchResult(
                url=url,
                final_url=final_url,
                status=status,
                headers=response_headers,
                content=content,
                text=text,
                truncated=truncated,
                retries=retries,
                rate_limit_wait_sec=rate_limit_wait,
                retry_after_header=retry_after_header,
                retry_after_sec=retry_after_sec,
                elapsed_sec=self._clock() - started,
            )

            lowered = text[:200_000].lower()
            if status == 429:
                raw = response_headers.get("retry-after")
                retry_after_header = raw
                retry_after_sec = _retry_after_seconds(raw)
                result.retry_after_header = raw
                result.retry_after_sec = retry_after_sec
                host_elapsed = round(self._clock() - host_started, 3)
                # A 429 may widen the host but must never shrink it: a Shopify
                # feed configured at 10 s stays at 10 s after the widening.
                self._host_interval[host] = max(
                    self._effective_interval(host),
                    RATE_LIMITED_HOST_INTERVAL_SEC,
                )
                wait: float | None
                if (
                    retry_after_sec is not None
                    and retry_after_sec > RETRY_AFTER_CAP_SEC
                ):
                    # The store asked for a cooldown longer than this client is
                    # allowed to sit in. Sleeping would only serve a page from
                    # inside the window, so stop now and let the caller see the
                    # exact retry_after_sec.
                    wait = None
                    stop_reason = (
                        f"retry_after above the {RETRY_AFTER_CAP_SEC:g}s cap"
                    )
                else:
                    if retry_after_sec is not None:
                        # Never shorter than the store's own Retry-After, and
                        # never longer than the cap.
                        wait = max(
                            retry_after_sec,
                            min(
                                retry_after_sec + float(self._jitter()),
                                RETRY_AFTER_CAP_SEC,
                            ),
                        )
                    else:
                        wait = RATE_LIMIT_BACKOFF_SEC[
                            min(retries, len(RATE_LIMIT_BACKOFF_SEC) - 1)
                        ]
                    spent = self._rate_limit_wait.get(host, 0.0)
                    if (
                        retries < RATE_LIMIT_MAX_RETRIES
                        and spent + wait <= RATE_LIMIT_WAIT_BUDGET_SEC
                    ):
                        logger.warning(
                            "rate limited host=%s path=%s attempt=%d/%d "
                            "retry_after=%s wait=%gs applied=yes "
                            "request_ordinal=%d host_elapsed_sec=%gs",
                            host,
                            path,
                            retries + 1,
                            RATE_LIMIT_MAX_RETRIES + 1,
                            "absent" if raw is None else raw,
                            wait,
                            request_ordinal,
                            host_elapsed,
                        )
                        self._rate_limit_wait[host] = spent + wait
                        wait_started = self._clock()
                        completed = self._sleep_in_chunks(
                            wait,
                            host=host,
                            path=path,
                            retry_after_sec=retry_after_sec,
                            request_ordinal=request_ordinal,
                        )
                        rate_limit_wait += max(
                            0.0, self._clock() - wait_started
                        )
                        if not completed:
                            result.error_class = "stopped"
                            result.error = (
                                "scan stop requested during a rate-limit wait"
                            )
                            result.rate_limit_wait_sec = rate_limit_wait
                            self.rate_limit_events.append(
                                {
                                    "host": host,
                                    "path": path,
                                    "retry_after_sec": retry_after_sec,
                                    "retry_after_header": raw,
                                    "request_ordinal": request_ordinal,
                                    "host_elapsed_sec": host_elapsed,
                                    "wait_sec": wait,
                                    "applied": False,
                                    "stopped": True,
                                }
                            )
                            logger.warning(
                                "rate limit wait stopped host=%s path=%s "
                                "waited=%gs",
                                host,
                                path,
                                rate_limit_wait,
                            )
                            return result
                        self.rate_limit_events.append(
                            {
                                "host": host,
                                "path": path,
                                "retry_after_sec": retry_after_sec,
                                "retry_after_header": raw,
                                "request_ordinal": request_ordinal,
                                "host_elapsed_sec": host_elapsed,
                                "wait_sec": wait,
                                "applied": True,
                            }
                        )
                        retries += 1
                        continue
                    stop_reason = (
                        "retries exhausted"
                        if retries >= RATE_LIMIT_MAX_RETRIES
                        else (
                            f"budget exhausted ({spent:g}s of "
                            f"{RATE_LIMIT_WAIT_BUDGET_SEC:g}s already waited)"
                        )
                    )
                wait_text = f"{wait:g}" if wait is not None else "none"
                logger.warning(
                    "rate limited host=%s path=%s attempt=%d/%d "
                    "retry_after=%s wait=%ss applied=no (%s) "
                    "request_ordinal=%d host_elapsed_sec=%gs",
                    host,
                    path,
                    retries + 1,
                    RATE_LIMIT_MAX_RETRIES + 1,
                    "absent" if raw is None else raw,
                    wait_text,
                    stop_reason,
                    request_ordinal,
                    host_elapsed,
                )
                self.rate_limit_events.append(
                    {
                        "host": host,
                        "path": path,
                        "retry_after_sec": retry_after_sec,
                        "retry_after_header": raw,
                        "request_ordinal": request_ordinal,
                        "host_elapsed_sec": host_elapsed,
                        "wait_sec": wait,
                        "applied": False,
                    }
                )
                result.blocked = True
                result.error_class = "http_429"
                result.error = (
                    f"blocked with HTTP 429 after {retries} retries "
                    f"(waited {rate_limit_wait:g}s)"
                )
                logger.info(
                    "rate limit outcome host=%s path=%s outcome=still blocked "
                    "retries=%d waited=%gs retry_after_sec=%s",
                    host,
                    path,
                    retries,
                    rate_limit_wait,
                    "absent" if retry_after_sec is None else retry_after_sec,
                )
                return result

            if status in BLOCKED_STATUSES:
                result.blocked = True
                result.error_class = f"http_{status}"
                result.error = f"blocked with HTTP {status}"
            elif any(marker in lowered for marker in CAPTCHA_MARKERS):
                result.blocked = True
                result.error_class = "captcha"
                result.error = "CAPTCHA or challenge page"
            elif status >= 400:
                result.error_class = f"http_{status}"
                result.error = f"HTTP {status}"
            if retries:
                logger.info(
                    "rate limit outcome host=%s path=%s outcome=%s "
                    "retries=%d waited=%gs",
                    host,
                    path,
                    "recovered" if result.ok else "still blocked",
                    retries,
                    rate_limit_wait,
                )
            return result

    def fetch(
        self,
        url: str,
        *,
        cap: int | None = None,
        headers: dict[str, str] | None = None,
        check_robots: bool = True,
    ) -> FetchResult:
        if check_robots:
            allowed, reason = self.robots_allowed(url)
            if not allowed:
                return FetchResult(
                    url=url,
                    error=reason,
                    error_class="robots_disallowed",
                    blocked=True,
                )
        return self._request(url, cap=cap, headers=headers)
