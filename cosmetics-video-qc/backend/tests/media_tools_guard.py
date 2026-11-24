"""One shared rule for the media tests: skip locally, FAIL when the tools are required.

A skip is invisible: a missing or broken ffmpeg quietly removes 27 media tests and
the run still reports success. That is how a 0xC0000139 Windows install hid for a
whole run.

Set `CI=true` (GitHub Actions) or `REQUIRE_MEDIA_TOOLS=1` to make the same checks
raise with the binary, the exit code and the fix. With neither set the historical
skip behaviour is unchanged, so a plain local run without ffmpeg still works.
"""

from __future__ import annotations

import importlib.util
import os

import pytest

from preprocessor.media_tools import check_binary

TRUTHY = frozenset({"1", "true", "yes", "on"})


def _flag(name: str) -> bool:
    return (os.getenv(name) or "").strip().lower() in TRUTHY


def media_tools_required() -> bool:
    """True when a missing media tool must fail the run instead of skipping it."""
    return _flag("CI") or _flag("REQUIRE_MEDIA_TOOLS")


def require_binary(name: str, binary: str) -> str:
    """The binary, or a skip locally / a failure when the media tools are required."""
    check = check_binary(name, binary)
    if check.ok:
        return binary
    message = f"{name}={check.binary} is not usable: {check.detail}"
    if media_tools_required():
        pytest.fail(
            f"{message}. Media tools are required here (CI=true or "
            "REQUIRE_MEDIA_TOOLS=1), so this is a failure instead of a skip. Install a "
            "working ffmpeg/ffprobe or point FFMPEG_PATH/FFPROBE_PATH at one.",
            pytrace=False,
        )
    pytest.skip(message)


def media_suite_skip_reason(tools) -> str | None:
    """Collection-time skip reason, or None when the suite should run.

    A module that builds its clips in a module-scoped fixture has to decide at
    COLLECTION time: fixtures are created before the test body, so an in-test guard
    would let the fixture hit a missing ffmpeg and ERROR instead of skipping. When the
    tools are required this returns None on purpose, so the run reaches the guard and
    fails with the binary and the exit code.
    """
    if media_tools_required():
        return None
    for name, binary in tools:
        check = check_binary(name, binary)
        if not check.ok:
            return f"{name}={check.binary} is not usable: {check.detail}"
    return None


def require_pymupdf(module: str = "fitz") -> None:
    """PyMuPDF is what the PDF layout tests parse with; without it they all skip."""
    if importlib.util.find_spec(module) is not None:
        return
    message = f"{module} (PyMuPDF) is not installed, so the PDF layout tests would skip"
    if media_tools_required():
        pytest.fail(
            f"{message}. Media tools are required here (CI=true or "
            "REQUIRE_MEDIA_TOOLS=1): install backend/requirements-dev.txt.",
            pytrace=False,
        )
    pytest.skip(message)
