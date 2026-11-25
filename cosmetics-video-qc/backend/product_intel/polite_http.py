"""Polite HTTP for Product Intel.

Rules (RUN 17, section 3 of the brief):
  * robots.txt is obeyed; a disallowed path is never fetched and is recorded;
  * at most one request per second per host;
  * a descriptive User-Agent;
  * a hard stop on CAPTCHA, 403 and 429 for that host;
  * no proxies, no evasion.

The client returns explicit outcomes instead of raising for expected network
states, so an extractor can record Blocked / Failed / Partial without guessing.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import requests

DEFAULT_USER_AGENT = (
    "ProductIntel/1.0 (Cosmetics.lk own-company price research; "
    "polite, 1 request/second/host, obeys robots.txt)"
)
DEFAULT_TIMEOUT_SEC = 30.0
DEFAULT_MAX_BYTES = 6_000_000
BLOCKED_STATUSES = {401, 403, 429}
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

    @property
    def ok(self) -> bool:
        return (
            self.status == 200
            and not self.blocked
            and not self.error
        )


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
    ):
        self.user_agent = user_agent
        self.min_interval_sec = max(0.0, float(min_interval_sec))
        self.timeout_sec = float(timeout_sec)
        self.max_bytes = int(max_bytes)
        self.robots_enabled = bool(robots_enabled)
        self.session = session or self._new_session()
        self.requests_made = 0
        self.bytes_read = 0

        self._lock = threading.Lock()
        self._last_request_at: dict[str, float] = {}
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
        if self.min_interval_sec <= 0:
            return
        with self._lock:
            now = time.monotonic()
            last = self._last_request_at.get(host)
            if last is not None:
                wait = self.min_interval_sec - (now - last)
                if wait > 0:
                    time.sleep(wait)
                    now = time.monotonic()
            self._last_request_at[host] = now

    def _request(
        self,
        url: str,
        *,
        cap: int | None = None,
        headers: dict[str, str] | None = None,
    ) -> FetchResult:
        started = time.monotonic()
        limit = int(cap or self.max_bytes)
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            return FetchResult(
                url=url,
                error="invalid URL",
                error_class="invalid_url",
                elapsed_sec=time.monotonic() - started,
            )

        self._throttle(parts.netloc.lower())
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
                elapsed_sec=time.monotonic() - started,
            )
        except Exception as exc:  # noqa: BLE001 - fake/transport boundary
            return FetchResult(
                url=url,
                error=str(exc)[:300],
                error_class="transport",
                elapsed_sec=time.monotonic() - started,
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
                elapsed_sec=time.monotonic() - started,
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
            elapsed_sec=time.monotonic() - started,
        )

        lowered = text[:200_000].lower()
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
