"""Polite HTTP for Product Intel.

Rules (RUN 17, section 3 of the brief):
  * robots.txt is obeyed; a disallowed path is never fetched and is recorded;
  * at most one request per second per host, widened to three seconds for the
    rest of the client's life once that host answers 429;
  * a descriptive User-Agent;
  * HTTP 429 is retried a bounded number of times, honouring Retry-After, with
    a per-host wait budget; the host is stopped only if the 429 persists;
  * a hard stop, with no retry, on CAPTCHA, 401 and 403 for that host;
  * no proxies, no evasion.

The client returns explicit outcomes instead of raising for expected network
states, so an extractor can record Blocked / Failed / Partial without guessing.
"""

from __future__ import annotations

import logging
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
RETRY_AFTER_CAP_SEC = 20.0
RATE_LIMIT_BACKOFF_SEC = (5.0, 15.0)
RATE_LIMIT_WAIT_BUDGET_SEC = 45.0
RATE_LIMITED_HOST_INTERVAL_SEC = 3.0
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

    @property
    def ok(self) -> bool:
        return (
            self.status == 200
            and not self.blocked
            and not self.error
        )


def _retry_after_seconds(value: str | None) -> float | None:
    """Retry-After as seconds, clamped to [1, cap]; None when unusable."""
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
    return max(1.0, min(RETRY_AFTER_CAP_SEC, seconds))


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
        self._lock = threading.Lock()
        self._last_request_at: dict[str, float] = {}
        self._host_interval: dict[str, float] = {}
        self._rate_limit_wait: dict[str, float] = {}
        self._robots: dict[str, tuple[bool, RobotFileParser | None]] = {}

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

    def _throttle(self, host: str) -> None:
        interval = max(self.min_interval_sec, self._host_interval.get(host, 0.0))
        if interval <= 0:
            return
        with self._lock:
            now = self._clock()
            last = self._last_request_at.get(host)
            if last is not None:
                wait = interval - (now - last)
                if wait > 0:
                    self._sleep(wait)
                    now = self._clock()
            self._last_request_at[host] = now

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
        retries = 0
        rate_limit_wait = 0.0
        retry_after_header: str | None = None

        while True:
            self._throttle(host)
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
                elapsed_sec=self._clock() - started,
            )

            lowered = text[:200_000].lower()
            if status == 429:
                raw = response_headers.get("retry-after")
                retry_after_header = raw
                result.retry_after_header = raw
                self._host_interval[host] = max(
                    self.min_interval_sec, RATE_LIMITED_HOST_INTERVAL_SEC
                )
                wait = _retry_after_seconds(raw)
                if wait is None:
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
                        "retry_after=%s wait=%gs applied=yes",
                        host,
                        path,
                        retries + 1,
                        RATE_LIMIT_MAX_RETRIES + 1,
                        "absent" if raw is None else raw,
                        wait,
                    )
                    self._rate_limit_wait[host] = spent + wait
                    self._sleep(wait)
                    rate_limit_wait += wait
                    retries += 1
                    continue

                if retries >= RATE_LIMIT_MAX_RETRIES:
                    stop_reason = "retries exhausted"
                else:
                    stop_reason = (
                        f"budget exhausted ({spent:g}s of "
                        f"{RATE_LIMIT_WAIT_BUDGET_SEC:g}s already waited)"
                    )
                logger.warning(
                    "rate limited host=%s path=%s attempt=%d/%d "
                    "retry_after=%s wait=%gs applied=no (%s)",
                    host,
                    path,
                    retries + 1,
                    RATE_LIMIT_MAX_RETRIES + 1,
                    "absent" if raw is None else raw,
                    wait,
                    stop_reason,
                )
                result.blocked = True
                result.error_class = "http_429"
                result.error = (
                    f"blocked with HTTP 429 after {retries} retries "
                    f"(waited {rate_limit_wait:g}s)"
                )
                logger.info(
                    "rate limit outcome host=%s path=%s outcome=still blocked "
                    "retries=%d waited=%gs",
                    host,
                    path,
                    retries,
                    rate_limit_wait,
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
