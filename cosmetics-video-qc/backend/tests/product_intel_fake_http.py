"""A tiny requests-shaped fake for Product Intel extraction tests."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable


@dataclass
class FakeResponse:
    status_code: int
    body: bytes = b""
    headers: dict[str, str] = field(default_factory=dict)
    url: str = ""
    encoding: str = "utf-8"

    def iter_content(self, chunk_size: int = 65_536):
        for index in range(0, len(self.body), chunk_size):
            yield self.body[index:index + chunk_size]

    def close(self):
        return None


class FakeSession:
    def __init__(self, router: Callable[[str], Any] | dict[str, Any]):
        self.router = router
        self.calls: list[str] = []
        self.closed = False

    def get(self, url, **kwargs):
        self.calls.append(url)
        value = self.router(url) if callable(self.router) else self.router.get(url)
        if value is None:
            raise RuntimeError(f"no fake response for {url}")
        if isinstance(value, Exception):
            raise value
        if isinstance(value, FakeResponse):
            if not value.url:
                value.url = url
            return value
        if isinstance(value, tuple):
            status, body = value[0], value[1]
            headers = value[2] if len(value) > 2 else {}
            return FakeResponse(status_code=status, body=body, headers=headers, url=url)
        return FakeResponse(status_code=200, body=value, url=url)

    def close(self):
        self.closed = True


def json_response(payload: str, status: int = 200, headers: dict[str, str] | None = None) -> FakeResponse:
    return FakeResponse(
        status_code=status,
        body=payload.encode("utf-8"),
        headers=headers or {"content-type": "application/json"},
    )


def html_response(payload: str, status: int = 200) -> FakeResponse:
    return FakeResponse(
        status_code=status,
        body=payload.encode("utf-8"),
        headers={"content-type": "text/html"},
    )
