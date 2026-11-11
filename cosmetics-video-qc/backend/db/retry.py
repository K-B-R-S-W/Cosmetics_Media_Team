"""P29: one retry with a fresh client for HTTP/2 connection drops on DB calls."""
from __future__ import annotations

import logging

logger = logging.getLogger("db.retry")

TRANSIENT = ("RemoteProtocolError", "ConnectionTerminated", "ReadTimeout", "ConnectError")


def is_transient(exc: BaseException) -> bool:
    name = type(exc).__name__
    if name in TRANSIENT:
        return True
    text = str(exc)
    return "ConnectionTerminated" in text or "RemoteProtocolError" in text


def retry_db_call(call, *, fresh_client=None):
    """Run ``call()``; on a transient connection drop, rebuild and retry once."""
    try:
        return call()
    except Exception as exc:  # noqa: BLE001 - only transient errors are retried
        if not is_transient(exc):
            raise
        logger.warning("Transient DB connection error (%s); retrying once", type(exc).__name__)
        if fresh_client is not None:
            fresh_client()
        return call()
