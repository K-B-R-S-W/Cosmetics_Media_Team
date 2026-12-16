"""Polite HTTP for Product Intel.

Rules (RUN 17, section 3 of the brief):
  * robots.txt is obeyed; a disallowed path is never fetched and is recorded;
  * at most one request per second per host, widened to three seconds for the
    rest of the client's life once that host answers 429; a Shopify feed host is
    paced at SHOPIFY_FEED_INTERVAL_DEFAULT_SEC (30 s) per request;
  * a descriptive User-Agent;
  * HTTP 429 is retried a bounded number of times, honouring Retry-After plus a
    small POSITIVE jitter, never less than the server asked for and never
    truncated by an internal ceiling. A wait that would exceed the per-host wait
    budget is not slept at all: the request is refused and the scan is deferred;
  * every 429 also writes a persistent per-host cooldown, so a brand-new scan
    (or a restarted worker) cannot start requesting that host inside the window;
  * a hard stop, with no retry, on CAPTCHA, 401 and 403 for that host;
  * no proxies, no evasion.

The client returns explicit outcomes instead of raising for expected network
states, so an extractor can record Blocked / Failed / Partial without guessing.
"""

from __future__ import annotations

import logging
import os
import random
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Callable, Protocol
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import requests

logger = logging.getLogger(__name__)

def _default_user_agent() -> str:
    company = "Cosmetics.lk"
    key = (os.getenv("COMPANY_KEY") or "").strip().lower()
    if key and not key.startswith("cosmetics"):
        company = (os.getenv("BRAND_NAME") or "").strip() or key
    return (
        f"ProductIntel/1.0 ({company} own-company price research; "
        "polite, 1 request/second/host, obeys robots.txt)"
    )


DEFAULT_USER_AGENT = _default_user_agent()
DEFAULT_TIMEOUT_SEC = 30.0
DEFAULT_MAX_BYTES = 6_000_000
BLOCKED_STATUSES = {401, 403, 429}
RATE_LIMIT_MAX_RETRIES = 2
RETRY_AFTER_JITTER_MAX_SEC = 3.0
RATE_LIMIT_BACKOFF_SEC = (15.0, 45.0)
# The most one host may be slept on for 429s during the life of one client. It
# gates whether a retry happens at all; it never shortens the server's own ask.
RATE_LIMIT_WAIT_BUDGET_SEC = 150.0
RATE_LIMITED_HOST_INTERVAL_SEC = 3.0
# Shopify's products.json is the page that starts the block: on the Fly worker
# page 4 answered 429 at 1 s and 2.5 s spacing, and two full Retry-After waits
# did not recover. A 10 s gap still answered 429 on the third request of a
# production scan (Retry-After: 60), so the feed host is now paced at 30 s per
# request from the very first one, robots.txt included.
SHOPIFY_FEED_INTERVAL_DEFAULT_SEC = 30.0
# One automatic retry after the first 429 for a Shopify feed host: if the retry
# is also refused, the store is reported as rate-limited instead of hammered.
SHOPIFY_FEED_MAX_RETRIES = 1
CAPTCHA_MARKERS = (
    "captcha",
    "cf-chl",
    "just a moment",
    "verify you are human",
    "checking your browser",
    "enable javascript and cookies",
)


# A challenge page is a small interstitial. A full shop page that merely contains the
# word (a reCAPTCHA on its contact form, a CSS class) is not one.
CHALLENGE_MAX_CHARS = 30_000
_TITLE_TAG_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)


def is_challenge_page(text: str, status: int) -> bool:
    lowered = (text or "")[:200_000].lower()
    if not any(marker in lowered for marker in CAPTCHA_MARKERS):
        return False
    if status == 503 or len(lowered) < CHALLENGE_MAX_CHARS:
        return True
    title = _TITLE_TAG_RE.search(lowered)
    return bool(title and any(marker in title.group(1) for marker in CAPTCHA_MARKERS))


def _positive_float(raw: str | None, default: float, *, name: str = "") -> float:
    """A non-negative float from a raw setting, or the default.

    Blank and unparseable values fall back instead of raising: a bad deploy
    variable must not stop the worker from pacing its requests at all.
    """
    if raw is None or not str(raw).strip():
        return float(default)
    try:
        value = float(str(raw).strip())
    except ValueError:
        logger.warning("ignoring unparseable %s=%r", name or "setting", raw)
        return float(default)
    if value < 0:
        logger.warning("ignoring negative %s=%r", name or "setting", raw)
        return float(default)
    return value


def shopify_feed_interval_sec() -> float:
    """The per-host Shopify feed interval, read fresh from the environment.

    The name is a literal so the deployment-surface test can see it, and the
    default is the 30 s safe value: an unset or unparseable setting must never
    fall back to the old, faster 10 s pace.
    """
    return _positive_float(
        os.getenv("PRODUCT_INTEL_SHOPIFY_FEED_INTERVAL_SEC"),
        SHOPIFY_FEED_INTERVAL_DEFAULT_SEC,
        name="PRODUCT_INTEL_SHOPIFY_FEED_INTERVAL_SEC",
    )


def normalise_host(host: str | None) -> str:
    """The cooldown key for a host: lowercase, no scheme, no port, no trailing dot."""
    raw = str(host or "").strip().lower()
    if not raw:
        return ""
    if "://" not in raw:
        raw = f"//{raw}"
    try:
        value = urlsplit(raw).hostname or ""
    except ValueError:
        value = raw.split("/")[0].split(":")[0]
    return value.rstrip(".")


class HostCooldownStore(Protocol):
    """Persistent per-host 429 cooldown.

    Kept as a Protocol so ``polite_http`` stays free of database imports and a
    test can pass a dict-backed fake. ``until`` is a POSIX timestamp.
    """

    def get_until(self, host: str) -> float | None: ...

    def set_until(
        self, host: str, until_ts: float, *, reason: str | None = None
    ) -> float | None:
        """Store the window and return the effective end (extend-only)."""
        ...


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
    # Set when this request never left the client because the host was still
    # inside a 429 cooldown saved by an earlier scan or worker.
    cooldown_wait_sec: float | None = None

    @property
    def ok(self) -> bool:
        return (
            self.status == 200
            and not self.blocked
            and not self.error
        )


def _retry_after_seconds(value: str | None, *, now_ts: float | None = None) -> float | None:
    """Retry-After as seconds, unclamped; None when unusable.

    Delta-seconds and an HTTP-date are both accepted. A date in the past is 0.
    The value is never shortened here; the caller decides whether it fits the
    wait budget and refuses the retry rather than serving a page early.

    ``now_ts`` exists so a test can drive the HTTP-date branch from a fake clock;
    the real caller passes ``time.time()`` through the client's wall clock.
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
        reference = (
            datetime.now(timezone.utc)
            if now_ts is None
            else datetime.fromtimestamp(float(now_ts), tz=timezone.utc)
        )
        seconds = (when - reference).total_seconds()
    if seconds != seconds or seconds in (float("inf"), float("-inf")):
        return None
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
        wall_clock: Callable[[], float] | None = None,
        jitter: Callable[[], float] | None = None,
        stop_check: Callable[[], bool] | None = None,
        wait_tick: Callable[[dict[str, Any]], None] | None = None,
        request_tick: Callable[[dict[str, Any]], None] | None = None,
        host_interval_overrides: dict[str, float] | None = None,
        host_cooldowns: HostCooldownStore | None = None,
        rate_limit_budget_sec: float | None = None,
    ):
        self.user_agent = user_agent
        self.min_interval_sec = max(0.0, float(min_interval_sec))
        self.timeout_sec = float(timeout_sec)
        self.max_bytes = int(max_bytes)
        # A caller with a person waiting may lower the 429 wait budget.
        self.rate_limit_budget_sec = float(
            RATE_LIMIT_WAIT_BUDGET_SEC
            if rate_limit_budget_sec is None
            else rate_limit_budget_sec
        )
        self.robots_enabled = bool(robots_enabled)
        self.session = session or self._new_session()
        self.requests_made = 0
        self.bytes_read = 0

        self._sleep = sleep or time.sleep
        self._clock = clock or time.monotonic
        # Cooldowns are absolute wall-clock instants, so they need a wall clock
        # rather than the monotonic one that paces requests.
        self._wall_clock = wall_clock or time.time
        self._jitter = jitter or (
            lambda: random.uniform(1.0, RETRY_AFTER_JITTER_MAX_SEC)
        )
        self._stop_check = stop_check
        self._wait_tick = wait_tick
        self._request_tick = request_tick
        # Persisted 429 windows: checked before every request (robots.txt
        # included) so a NEW scan cannot start inside the window an earlier one
        # opened.
        self.host_cooldowns = host_cooldowns
        self.host_interval_overrides = {
            str(host): max(0.0, float(seconds))
            for host, seconds in dict(host_interval_overrides or {}).items()
        }
        # Hosts whose 429 retries are capped lower than the global default.
        self.host_retry_overrides: dict[str, int] = {}
        self.rate_limit_events: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._last_request_at: dict[str, float] = {}
        self._host_interval: dict[str, float] = {}
        self._rate_limit_wait: dict[str, float] = {}
        self._host_started_at: dict[str, float] = {}
        self._host_request_count: dict[str, int] = {}
        self._robots: dict[str, tuple[bool, RobotFileParser | None, str]] = {}
        # Why a robots.txt read was blocked without the server answering. Kept
        # apart from the cache so a cooldown deferral never becomes an allow-all.
        self._robots_block_reason: dict[str, str] = {}
        # Cooldowns this client has already waited out, so a retry it just slept
        # for is not held back a second time by the same persisted window.
        self._satisfied_cooldowns: dict[str, float] = {}
        # TELEMETRY ONLY: the wall-clock instant of the previous 429 per host, so
        # the log line can report the observed recovery window.
        self._last_429_at: dict[str, float] = {}

    def set_host_interval_override(self, host: str, seconds: float) -> None:
        self.host_interval_overrides[str(host).lower()] = max(0.0, float(seconds))

    def set_host_retry_limit(self, host: str, retries: int) -> None:
        """Cap the automatic 429 retries for one host (Shopify feeds use 1)."""
        self.host_retry_overrides[str(host).lower()] = max(0, int(retries))

    def _max_retries_for(self, host: str) -> int:
        return self.host_retry_overrides.get(host, RATE_LIMIT_MAX_RETRIES)

    def cooldown_remaining(self, host: str) -> float:
        """Seconds left on the persisted 429 window for ``host``, or 0.

        The store is authoritative: a minute-long Retry-After from one scan must
        still hold when a different scan (or a restarted worker) asks for the
        same host. A read failure is treated as "no cooldown" so a database blip
        cannot wedge scraping forever.
        """
        if self.host_cooldowns is None:
            return 0.0
        key = normalise_host(host)
        if not key:
            return 0.0
        try:
            until = self.host_cooldowns.get_until(key)
        except Exception:  # noqa: BLE001 - a cooldown read must never fail a scan
            logger.warning("could not read the host cooldown for %s", key, exc_info=True)
            return 0.0
        if until is None:
            return 0.0
        if float(until) <= self._satisfied_cooldowns.get(key, 0.0):
            return 0.0
        return max(0.0, float(until) - float(self._wall_clock()))

    def record_cooldown(self, host: str, seconds: float, *, reason: str | None = None) -> float:
        """Persist a 429 window for ``host`` and return its absolute end.

        The end can only move later: a longer Retry-After extends the window, and
        a shorter one never cuts it short. The store applies the same max() rule,
        so two workers cannot shorten each other's cooldown.
        """
        key = normalise_host(host)
        seconds = max(0.0, float(seconds))
        proposed = float(self._wall_clock()) + seconds
        if self.host_cooldowns is None or not key:
            return proposed
        try:
            until = self.host_cooldowns.set_until(key, proposed, reason=reason)
        except Exception:  # noqa: BLE001 - persistence is best effort per call
            logger.warning("could not persist the host cooldown for %s", key, exc_info=True)
            return proposed
        return proposed if until is None else max(proposed, float(until))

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

    def _robots_for(self, origin: str) -> tuple[bool, RobotFileParser | None, str]:
        cached = self._robots.get(origin)
        if cached is not None:
            return cached

        robots_url = urljoin(origin + "/", "robots.txt")
        result = self._request(robots_url, cap=512_000)
        if result.status in (401, 403):
            value = (False, None)
        elif not result.ok and result.error_class in ("http_429_cooldown", "stopped"):
            # The request never happened: the host is inside a saved 429 window,
            # or the scan was stopped. Treating that as "robots unavailable means
            # allow" (RFC 9309) would cache an allow-all for this origin and let
            # the rest of the client bypass robots.txt. Record the real cause but
            # do not cache it, so a later, allowed attempt re-reads robots.txt.
            self._robots_block_reason[origin] = result.error or "robots.txt was not requested"
            return (False, None, result.error or "robots.txt was not requested")
        elif result.status in (404, 410) or not result.ok:
            # RFC 9309: unavailable robots means allow; 401/403 above is the
            # documented deny-everything case.
            value = (True, None)
        else:
            parser = RobotFileParser()
            parser.set_url(robots_url)
            parser.parse(result.text.splitlines())
            value = (True, parser)
        self._robots[origin] = (value[0], value[1], "")
        return self._robots[origin]

    def robots_allowed(self, url: str) -> tuple[bool, str | None]:
        if not self.robots_enabled:
            return True, None
        origin = self._origin(url)
        allow_all, parser, why = self._robots_for(origin)
        if not allow_all:
            return False, why or f"robots.txt returned a denial at {origin}"
        if parser is None:
            return True, None
        if parser.can_fetch(self.user_agent, url):
            return True, None
        return False, f"robots.txt disallows {url}"

    def robots_refused(self, url: str) -> bool:
        """True when the server refused robots.txt itself (401/403), so no rules were read."""
        return self._robots.get(self._origin(url)) == (False, None, "")

    def _robots_block_class(self, url: str) -> str:
        """The error class for a robots block, keeping a real cause visible.

        A robots.txt request that was deferred by a saved 429 cooldown or cut off
        by a stop was never a "robots.txt says no". Reporting it as a robots
        denial would mislabel the store in the UI, so the underlying cause wins.
        """
        why = self._robots_block_reason.get(self._origin(url), "")
        if why.startswith("host is inside a 429 cooldown"):
            return "http_429_cooldown"
        if "stop requested" in why:
            return "stopped"
        return "robots_disallowed"

    # ------------------------------------------------------------ requests ----

    def _effective_interval(self, host: str) -> float:
        return max(
            self.min_interval_sec,
            self.host_interval_overrides.get(host, 0.0),
            self._host_interval.get(host, 0.0),
        )

    def _sleep_with_stop(self, seconds: float) -> bool:
        """Sleep in 1 s chunks; True when the whole wait elapsed.

        Used by the ordinary host spacing, so a stop request ends a 30 s gap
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
        # A zero base interval means "no pacing" for hosts nobody named (tests
        # and one-off probes). An explicit per-host override always applies: it
        # is a deliberate politeness decision for that one host, not a widening
        # of the base, so it must not disappear when min_interval_sec is 0.
        if self.min_interval_sec <= 0 and host not in self.host_interval_overrides:
            return True
        interval = self._effective_interval(host)
        if interval <= 0:
            return True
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

    def _wait_out_cooldown(self, *, host: str, path: str) -> dict[str, Any]:
        """Honour a persisted 429 window before the next request.

        Returns ``{"allowed": bool, ...}``. A window that fits the wait budget is
        slept on (stop-aware, in one-second chunks) so the scan can continue; a
        window longer than the budget is not slept on at all, because serving a
        page from inside it is exactly what the server asked us not to do. The
        caller then defers the store instead of retrying early.

        This runs before every request, robots.txt included: a new scan must not
        open with a fetch the previous one was told to postpone.
        """
        remaining = self.cooldown_remaining(host)
        if remaining <= 0:
            return {"allowed": True, "waited_sec": 0.0}
        if remaining > self.rate_limit_budget_sec:
            logger.warning(
                "host cooldown defers the request host=%s path=%s remaining=%gs "
                "budget=%gs",
                host,
                path,
                remaining,
                self.rate_limit_budget_sec,
            )
            return {
                "allowed": False,
                "waited_sec": 0.0,
                "remaining_sec": remaining,
            }
        completed = self._sleep_in_chunks(
            remaining,
            host=host,
            path=path,
            retry_after_sec=remaining,
            request_ordinal=self._host_request_count.get(host, 0),
        )
        return {
            "allowed": completed,
            "waited_sec": 0.0 if not completed else remaining,
            "remaining_sec": remaining,
            "stopped": not completed,
        }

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
        max_retries = self._max_retries_for(host)
        retries = 0
        rate_limit_wait = 0.0
        cooldown_wait = 0.0
        retry_after_header: str | None = None
        retry_after_sec: float | None = None

        while True:
            cooldown = self._wait_out_cooldown(host=host, path=path)
            if not cooldown["allowed"]:
                stopped = bool(cooldown.get("stopped"))
                remaining = float(cooldown["remaining_sec"])
                if not stopped:
                    # Reported like a 429 so the worker can show when the store
                    # may be retried. No request was made, and none will be until
                    # the saved window ends.
                    self.rate_limit_events.append(
                        {
                            "host": host,
                            "path": path,
                            "retry_after_sec": remaining,
                            "retry_after_header": None,
                            "request_ordinal": self._host_request_count.get(host, 0) + 1,
                            "host_elapsed_sec": round(self._clock() - host_started, 3),
                            "wait_sec": 0.0,
                            "cooldown_until": float(self._wall_clock()) + remaining,
                            "applied": False,
                            "deferred": True,
                        }
                    )
                return FetchResult(
                    url=url,
                    error=(
                        "scan stop requested during the host cooldown"
                        if stopped
                        else (
                            "host is inside a 429 cooldown of "
                            f"{remaining:g}s"
                        )
                    ),
                    error_class=("stopped" if stopped else "http_429_cooldown"),
                    blocked=not stopped,
                    retries=retries,
                    rate_limit_wait_sec=rate_limit_wait,
                    retry_after_header=retry_after_header,
                    retry_after_sec=retry_after_sec,
                    cooldown_wait_sec=remaining,
                    elapsed_sec=self._clock() - started,
                )
            cooldown_wait += float(cooldown.get("waited_sec") or 0.0)
            if not self._throttle(host):
                return FetchResult(
                    url=url,
                    error="scan stop requested during the host spacing wait",
                    error_class="stopped",
                    retries=retries,
                    rate_limit_wait_sec=rate_limit_wait,
                    retry_after_header=retry_after_header,
                    retry_after_sec=retry_after_sec,
                    cooldown_wait_sec=cooldown_wait,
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

            if status == 429:
                raw = response_headers.get("retry-after")
                retry_after_header = raw
                retry_after_sec = _retry_after_seconds(
                    raw, now_ts=float(self._wall_clock())
                )
                result.retry_after_header = raw
                result.retry_after_sec = retry_after_sec
                host_elapsed = round(self._clock() - host_started, 3)
                # TELEMETRY ONLY. How much had been read before this 429, and how
                # long since the previous one for this host. Nothing branches on
                # these: they exist so the real recovery window can be learned
                # from the logs instead of guessed with adaptive spacing.
                previous_429 = self._last_429_at.get(host)
                if previous_429 is None:
                    # A new scan builds a new client, so the in-memory map cannot
                    # remember the previous refusal. The persisted cooldown row
                    # can: its updated_at is when that window was last extended.
                    persisted = getattr(self.host_cooldowns, "get_last_at", None)
                    if callable(persisted):
                        try:
                            previous_429 = persisted(host)
                        except Exception:  # noqa: BLE001 - telemetry only
                            previous_429 = None
                seconds_since_previous = (
                    None
                    if previous_429 is None
                    else round(float(self._wall_clock()) - previous_429, 3)
                )
                self._last_429_at[host] = float(self._wall_clock())
                logger.warning(
                    "shopify 429 telemetry host=%s path=%s "
                    "pages_read_before_429=%d seconds_since_previous_429=%s",
                    host,
                    path,
                    max(0, int(request_ordinal) - 1),
                    "first" if seconds_since_previous is None else seconds_since_previous,
                )
                # A 429 may widen the host but must never shrink it: a Shopify
                # feed configured at 30 s stays at 30 s after the widening.
                self._host_interval[host] = max(
                    self._effective_interval(host),
                    RATE_LIMITED_HOST_INTERVAL_SEC,
                )

                # The wait the server asked for. A Retry-After is honoured in
                # full: the jitter is ADDED to it, never subtracted, and nothing
                # here shortens it. When the header is absent or unusable, the
                # fixed backoff schedule stands in for it.
                if retry_after_sec is not None:
                    wait = retry_after_sec + max(0.0, float(self._jitter()))
                else:
                    wait = RATE_LIMIT_BACKOFF_SEC[
                        min(retries, len(RATE_LIMIT_BACKOFF_SEC) - 1)
                    ]

                # Record the window BEFORE any wait: it must survive a stop, a
                # crash or a worker restart, and a new scan must see it. A
                # longer window replaces a shorter one; a shorter one never
                # replaces a longer one.
                cooldown_until = self.record_cooldown(
                    host, wait, reason=f"http_429 {path}"
                )

                spent = self._rate_limit_wait.get(host, 0.0)
                if retries >= max_retries:
                    stop_reason = (
                        f"retries exhausted ({max_retries} allowed for this host)"
                    )
                elif spent + wait > self.rate_limit_budget_sec:
                    # Sleeping this would blow the budget, and retrying sooner
                    # would serve a page from inside the window the server asked
                    # us to leave. Defer the store instead.
                    stop_reason = (
                        f"budget exhausted ({spent:g}s of "
                        f"{self.rate_limit_budget_sec:g}s already waited, "
                        f"another {wait:g}s requested)"
                    )
                else:
                    stop_reason = ""
                    logger.warning(
                        "rate limited host=%s path=%s attempt=%d/%d "
                        "retry_after=%s wait=%gs applied=yes "
                        "request_ordinal=%d host_elapsed_sec=%gs",
                        host,
                        path,
                        retries + 1,
                        max_retries + 1,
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
                    rate_limit_wait += max(0.0, self._clock() - wait_started)
                    if not completed:
                        result.error_class = "stopped"
                        result.error = (
                            "scan stop requested during a rate-limit wait"
                        )
                        result.rate_limit_wait_sec = rate_limit_wait
                        # The cooldown stays exactly where it was written: a
                        # stop must never shorten or erase the host's window.
                        self.rate_limit_events.append(
                            {
                                "host": host,
                                "path": path,
                                "retry_after_sec": retry_after_sec,
                                "retry_after_header": raw,
                                "request_ordinal": request_ordinal,
                                "host_elapsed_sec": host_elapsed,
                                "wait_sec": wait,
                                "cooldown_until": cooldown_until,
                                "applied": False,
                                "stopped": True,
                            }
                        )
                        logger.warning(
                            "rate limit wait stopped host=%s path=%s waited=%gs",
                            host,
                            path,
                            rate_limit_wait,
                        )
                        return result
                    # This client has now waited out the window it just wrote,
                    # so the loop's cooldown gate must not wait for it again.
                    self._satisfied_cooldowns[normalise_host(host)] = cooldown_until
                    self.rate_limit_events.append(
                        {
                            "host": host,
                            "path": path,
                            "retry_after_sec": retry_after_sec,
                            "retry_after_header": raw,
                            "request_ordinal": request_ordinal,
                            "host_elapsed_sec": host_elapsed,
                            "wait_sec": wait,
                            "cooldown_until": cooldown_until,
                            "applied": True,
                        }
                    )
                    retries += 1
                    continue

                wait_text = f"{wait:g}"
                logger.warning(
                    "rate limited host=%s path=%s attempt=%d/%d "
                    "retry_after=%s wait=%ss applied=no (%s) "
                    "request_ordinal=%d host_elapsed_sec=%gs",
                    host,
                    path,
                    retries + 1,
                    max_retries + 1,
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
                        "cooldown_until": cooldown_until,
                        "applied": False,
                    }
                )
                result.blocked = True
                result.error_class = "http_429"
                result.error = (
                    f"blocked with HTTP 429 after {retries} retries "
                    f"(waited {rate_limit_wait:g}s; {stop_reason})"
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
            elif is_challenge_page(text, status):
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
                error_class = self._robots_block_class(url)
                return FetchResult(
                    url=url,
                    error=reason,
                    error_class=error_class,
                    # A cooldown deferral is a rate limit, not a robots denial;
                    # only a real robots.txt refusal is `blocked`.
                    blocked=error_class == "robots_disallowed",
                )
        return self._request(url, cap=cap, headers=headers)
