from __future__ import annotations

import logging
import os
from dataclasses import dataclass

logger = logging.getLogger("worker.runtime_config")


def _positive_int(name: str, default: int, legacy: str | None = None) -> int:
    raw = os.getenv(name)
    if raw is None and legacy and os.getenv(legacy) is not None:
        raw = os.getenv(legacy)
        logger.warning("%s is deprecated; use %s", legacy, name)
    try:
        value = int(raw) if raw is not None else default
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value <= 0:
        raise RuntimeError(f"{name} must be positive")
    return value


@dataclass(frozen=True)
class RuntimeConfig:
    job_hard_timeout_sec: int
    scraper_hard_timeout_sec: int
    reclaim_after_sec: int
    reclaim_safety_margin_sec: int
    competitor_check_hard_timeout_sec: int = 3600

    @classmethod
    def from_env(cls) -> "RuntimeConfig":
        config = cls(
            job_hard_timeout_sec=_positive_int("WORKER_JOB_HARD_TIMEOUT_SEC", 1800, "VIDEO_JOB_TIMEOUT_SEC"),
            scraper_hard_timeout_sec=_positive_int("WORKER_SCRAPER_HARD_TIMEOUT_SEC", 3600, "SCRAPER_TIMEOUT_SEC"),
            reclaim_after_sec=_positive_int("WORKER_RECLAIM_AFTER_SEC", 2100, "JOB_STALE_AFTER_SEC"),
            reclaim_safety_margin_sec=_positive_int("WORKER_RECLAIM_SAFETY_MARGIN_SEC", 300),
            competitor_check_hard_timeout_sec=_positive_int(
                "WORKER_COMPETITOR_CHECK_HARD_TIMEOUT_SEC", 3600
            ),
        )
        minimum = config.job_hard_timeout_sec + config.reclaim_safety_margin_sec
        if config.reclaim_after_sec < minimum:
            raise RuntimeError(
                "WORKER_RECLAIM_AFTER_SEC must be at least "
                "WORKER_JOB_HARD_TIMEOUT_SEC + WORKER_RECLAIM_SAFETY_MARGIN_SEC"
            )
        return config
