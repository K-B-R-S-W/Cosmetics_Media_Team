"""Transient-error classification shared by the repository and the worker."""

from __future__ import annotations

TRANSIENT_EXCEPTION_NAMES = (
    "readerror",
    "remoteprotocolerror",
    "connecterror",
    "readtimeout",
    "connecttimeout",
    "timeout",
    "operationalerror",
    "interfaceerror",
)
TRANSIENT_TEXT_MARKERS = (
    "sslv3_alert_bad_record_mac",
    "readerror",
    "remoteprotocolerror",
    "connection reset",
    "server disconnected",
    "timed out",
    "timeout",
    "temporarily unavailable",
    "bad gateway",
    "service unavailable",
    "too many requests",
    "connection aborted",
    "connection refused",
    "broken pipe",
    "eof occurred",
    "max clients reached",
    "pool",
)


def is_transient_error(exc: BaseException) -> bool:
    name = type(exc).__name__.lower()
    if name in TRANSIENT_EXCEPTION_NAMES:
        return True
    text = str(exc).lower()
    return any(marker in text for marker in TRANSIENT_TEXT_MARKERS)
