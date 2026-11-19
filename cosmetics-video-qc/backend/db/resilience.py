"""Retry policy for transient Supabase/PostgREST transport failures.

Only transport errors and HTTP 5xx/gateway statuses are retried. A 4xx is a
programming/permission error and must surface immediately. Between attempts the
shared Supabase client is reset so a dead HTTP connection is never reused.

Logs contain the exception type and attempt number only: no URL, headers or
database rows.
"""

from __future__ import annotations

import logging
import random
import time
from typing import Any, Callable

import httpx
from postgrest.exceptions import APIError

logger = logging.getLogger(__name__)

TRANSIENT_STATUS = {502, 503, 504, 520, 521, 522, 523, 524}
DEFAULT_ATTEMPTS = 4
DEFAULT_BASE_DELAY = 0.5
DEFAULT_MAX_DELAY = 4.0


def is_transient_error(exc: BaseException) -> bool:
    """True only for transport errors and 5xx/gateway PostgREST API errors."""
    if isinstance(exc, httpx.TransportError):
        return True
    if isinstance(exc, APIError):
        try:
            status = int(exc.code)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return False
        return status in TRANSIENT_STATUS
    return False


def with_retries(
    operation: Callable[[Any], Any],
    *,
    attempts: int = DEFAULT_ATTEMPTS,
    base_delay: float = DEFAULT_BASE_DELAY,
    max_delay: float = DEFAULT_MAX_DELAY,
    sleep: Callable[[float], None] = time.sleep,
    rng: Callable[[], float] = random.random,
    get_client: Callable[[], Any] | None = None,
    reset_client: Callable[[], None] | None = None,
) -> Any:
    """Run ``operation(client)`` with transient-error retries.

    ``get_client`` and ``reset_client`` are injected in tests; production passes
    db.client.get_db / reset_db_client.
    """
    if get_client is None or reset_client is None:
        from db.client import get_db, reset_db_client

        get_client = get_client or get_db
        reset_client = reset_client or reset_db_client

    last_error: BaseException | None = None
    for attempt in range(1, max(1, attempts) + 1):
        client = get_client()
        try:
            return operation(client)
        except BaseException as exc:  # noqa: BLE001 - re-raised below unless transient
            last_error = exc
            if not is_transient_error(exc) or attempt >= attempts:
                raise
            delay = min(max_delay, base_delay * (2 ** (attempt - 1)))
            delay = max(0.0, delay * (0.85 + 0.3 * rng()))
            logger.warning(
                "Transient database error %s on attempt %d/%d; resetting the client",
                type(exc).__name__,
                attempt,
                attempts,
            )
            try:
                reset_client()
            except Exception as reset_exc:  # noqa: BLE001 - reset must not mask the DB error
                logger.warning("Database client reset failed: %s", type(reset_exc).__name__)
            sleep(delay)
    assert last_error is not None
    raise last_error
