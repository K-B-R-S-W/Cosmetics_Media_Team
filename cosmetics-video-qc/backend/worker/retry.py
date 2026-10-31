"""
worker/retry.py — Resilient Exponential Backoff Retry Utility
Master Spec v1 (§7, §25)
"""
from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from functools import wraps
from typing import Any

logger = logging.getLogger("worker.retry")


def with_retry(
    max_retries: int = 3,
    initial_delay: float = 1.0,
    backoff_factor: float = 2.0,
    jitter: bool = True,
    retryable_exceptions: tuple[type[Exception], ...] = (Exception,),
) -> Callable:
    """Decorator to retry functions on transient errors with exponential backoff."""
    def decorator(func: Callable) -> Callable:
        @wraps(func)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            delay = initial_delay
            last_err = None
            for attempt in range(1, max_retries + 1):
                try:
                    return func(*args, **kwargs)
                except retryable_exceptions as e:
                    last_err = e
                    if attempt == max_retries:
                        logger.error(
                            "Function %s failed after %d retries: %s",
                            func.__name__, max_retries, e
                        )
                        raise
                    sleep_time = delay * (1 + (random.random() * 0.25 if jitter else 0))
                    logger.warning(
                        "Retry %d/%d for %s after %.2fs due to: %s",
                        attempt, max_retries, func.__name__, sleep_time, e
                    )
                    time.sleep(sleep_time)
                    delay *= backoff_factor
            if last_err:
                raise last_err
        return wrapper
    return decorator
