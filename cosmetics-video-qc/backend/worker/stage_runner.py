"""
worker/stage_runner.py — Idempotent Stage Executor with Time Tracking & Error Handling
Master Spec v1 (§3, §7)
"""
from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger("worker.stage_runner")


@dataclass
class StageResult:
    stage_name: str
    success: bool
    output: Any = None
    duration_sec: float = 0.0
    error_message: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


class StageRunner:
    """Executes a named pipeline stage with timing and fault isolation."""

    @staticmethod
    def run_stage(
        stage_name: str,
        func: Callable[..., Any],
        *args: Any,
        **kwargs: Any
    ) -> StageResult:
        logger.info(">>> Starting stage: %s", stage_name)
        start_time = time.time()
        try:
            output = func(*args, **kwargs)
            duration = round(time.time() - start_time, 3)
            logger.info("<<< Stage %s completed in %.2fs", stage_name, duration)
            return StageResult(
                stage_name=stage_name,
                success=True,
                output=output,
                duration_sec=duration
            )
        except Exception as e:
            duration = round(time.time() - start_time, 3)
            logger.exception("!!! Stage %s failed after %.2fs: %s", stage_name, duration, e)
            detail = f"{type(e).__name__}: {e}" if str(e).strip() else type(e).__name__
            return StageResult(
                stage_name=stage_name,
                success=False,
                duration_sec=duration,
                error_message=detail,
            )
