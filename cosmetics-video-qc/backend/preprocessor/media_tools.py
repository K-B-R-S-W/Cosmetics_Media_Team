"""Are the external media binaries actually runnable?

`FFMPEG_PATH` / `FFPROBE_PATH` can point at a file that exists and still cannot
work. The usual case is Windows: a conda environment ships its own ffmpeg, that
copy shadows the system build, and every call dies with 0xC0000139
(STATUS_ENTRYPOINT_NOT_FOUND). A "does the path exist" check calls that healthy.

Every check here therefore runs `<binary> -version` and reads the exit code.
The worker logs the result once at startup and the test guard turns it into a
failure instead of a skip when the tools are required.
"""

from __future__ import annotations

import logging
import os
import subprocess
from dataclasses import dataclass

logger = logging.getLogger(__name__)

VERSION_FLAG = "-version"
DEFAULT_TIMEOUT_SEC = 20.0


@dataclass(frozen=True)
class BinaryCheck:
    """The outcome of `<binary> -version`; `returncode` is None when it never ran."""

    name: str
    binary: str
    returncode: int | None
    detail: str

    @property
    def ok(self) -> bool:
        return self.returncode == 0


def _describe_exit(returncode: int) -> str:
    """A readable exit code; Windows NTSTATUS values are also shown in hex."""
    unsigned = returncode & 0xFFFFFFFF
    if unsigned >= 0x80000000:
        return f"exited with code {returncode} (0x{unsigned:08X})"
    return f"exited with code {returncode}"


def check_binary(name: str, binary: str, timeout: float = DEFAULT_TIMEOUT_SEC) -> BinaryCheck:
    """Run `<binary> -version`. A broken install becomes a failed check, never an exception."""
    binary = (binary or "").strip()
    if not binary:
        return BinaryCheck(name, binary, None, "no binary is configured")
    try:
        completed = subprocess.run(
            [binary, VERSION_FLAG],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError:
        return BinaryCheck(name, binary, None, "the executable was not found")
    except subprocess.TimeoutExpired:
        return BinaryCheck(
            name, binary, None, f"`{VERSION_FLAG}` timed out after {timeout:.0f}s"
        )
    except OSError as exc:
        return BinaryCheck(name, binary, None, f"the executable could not be started: {exc}")
    if completed.returncode != 0:
        return BinaryCheck(name, binary, completed.returncode, f"`{VERSION_FLAG}` {_describe_exit(completed.returncode)}")
    return BinaryCheck(name, binary, 0, f"`{VERSION_FLAG}` exited 0")


def check_media_tools() -> list[BinaryCheck]:
    """ffmpeg and ffprobe as configured in the environment, in that order."""
    return [
        check_binary("FFMPEG_PATH", os.getenv("FFMPEG_PATH", "ffmpeg")),
        check_binary("FFPROBE_PATH", os.getenv("FFPROBE_PATH", "ffprobe")),
    ]


def log_media_tools() -> list[BinaryCheck]:
    """Startup check: one log line per binary. Never raises and never changes a job."""
    try:
        checks = check_media_tools()
    except Exception as exc:  # noqa: BLE001 - a health check must not kill the worker
        logger.error(
            "Media tool check could not run: %s: %s", type(exc).__name__, exc
        )
        return []
    for check in checks:
        if check.ok:
            logger.info("Media tool OK: %s=%s", check.name, check.binary)
            continue
        logger.error(
            "Media tool NOT WORKING: %s=%s %s. Media jobs will fail until this runs; "
            "install a working build or point %s at one (see docs/ci-cd.md).",
            check.name,
            check.binary,
            check.detail,
            check.name,
        )
    return checks
