"""Real per-profile progress writer for Competitor Intelligence scraper_runs."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any, Callable

logger = logging.getLogger("competitors.scan_progress")

PHASE_STARTING = "starting"
PHASE_SCANNING = "scanning"
PHASE_SAVING = "saving"
PHASE_DONE = "done"

PHASES = (PHASE_STARTING, PHASE_SCANNING, PHASE_SAVING, PHASE_DONE)

PROGRESS_SCANNING_CEILING = 95
PROGRESS_SAVING_PERCENT = 97
PROGRESS_DONE_PERCENT = 100
PROGRESS_WRITE_INTERVAL_SEC = 2.0

PROGRESS_COLUMNS = (
    "progress_phase",
    "progress_done",
    "progress_total",
    "progress_label",
    "progress_updated_at",
)

PLATFORM_DISPLAY_NAMES: dict[str, str] = {
    "instagram": "Instagram",
    "tiktok": "TikTok",
    "youtube": "YouTube",
    "facebook": "Facebook",
}


def format_platform_name(platform: Any) -> str:
    raw = str(platform or "").strip()
    if not raw:
        return ""
    return PLATFORM_DISPLAY_NAMES.get(raw.lower(), raw.capitalize())


def format_target_label(brand: Any, platform: Any) -> str:
    brand_text = str(brand or "").strip()
    platform_text = format_platform_name(platform)
    if brand_text and platform_text:
        return f"{brand_text} · {platform_text}"
    return brand_text or platform_text


def progress_percent(
    phase: str | None,
    *,
    done: Any = None,
    total: Any = None,
) -> int | None:
    if phase == PHASE_SCANNING:
        done_n = _coerce_count(done)
        total_n = _coerce_count(total)
        if done_n is None or total_n is None or total_n <= 0:
            return None
        scaled = round(done_n * PROGRESS_SCANNING_CEILING / total_n)
        return max(0, min(PROGRESS_SCANNING_CEILING, scaled))
    if phase == PHASE_SAVING:
        return PROGRESS_SAVING_PERCENT
    if phase == PHASE_DONE:
        return PROGRESS_DONE_PERCENT
    return None


def looks_like_missing_column(
    error: BaseException,
    columns: tuple[str, ...] = PROGRESS_COLUMNS,
) -> bool:
    text = str(error or "")
    if not any(col in text for col in columns):
        return False
    lowered = text.lower()
    return any(
        marker in lowered
        for marker in (
            "does not exist",
            "pgrst204",
            "pgrs204",
            "could not find the",
            "schema cache",
            "42703",
            "undefined column",
        )
    )


class ScraperProgress:
    """Throttled, best-effort ``scraper_runs.progress_*`` writer for one run."""

    def __init__(
        self,
        db: Any,
        run_id: str | None,
        *,
        interval_sec: float = PROGRESS_WRITE_INTERVAL_SEC,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._db = db
        self._run_id = str(run_id) if run_id else None
        self._interval = max(0.0, float(interval_sec))
        self._clock = clock
        self._disabled = not bool(self._run_id)
        self._closed = False
        self._last_write_at: float | None = None
        self._last_written: tuple[str | None, int | None, int | None, str | None] = (
            None,
            None,
            None,
            None,
        )

    @property
    def disabled(self) -> bool:
        return self._disabled

    @property
    def closed(self) -> bool:
        return self._closed

    def __call__(self, done: Any, total: Any, label: Any = None) -> None:
        self.update(PHASE_SCANNING, done=done, total=total, label=label)

    def update(
        self,
        phase: str,
        *,
        done: Any = None,
        total: Any = None,
        label: Any = None,
        force: bool = False,
    ) -> None:
        if self._disabled or self._closed:
            return
        try:
            clean_phase = str(phase or "").strip() or None
            if clean_phase not in PHASES:
                return
            done_n = _coerce_count(done)
            total_n = _coerce_count(total)
            label_text = _coerce_label(label)
            phase_changed = clean_phase != self._last_written[0]
            state = (clean_phase, done_n, total_n, label_text)
            if not force and state == self._last_written:
                return
            if not force and not phase_changed and self._last_write_at is not None:
                if self._clock() - self._last_write_at < self._interval:
                    return
            if not self._write(clean_phase, done_n, total_n, label_text):
                return
            self._last_written = state
            self._last_write_at = self._clock()
        except Exception as exc:  # noqa: BLE001
            logger.debug("Scraper progress update skipped: %s", type(exc).__name__)

    def mark_done(
        self,
        *,
        done: Any = None,
        total: Any = None,
        label: Any = None,
    ) -> None:
        # Written as a separate best-effort statement while status is still 'running'
        # so the final status UPDATE never carries progress_* columns.
        self.update(PHASE_DONE, done=done, total=total, label=label, force=True)
        self.close()

    def close(self) -> None:
        self._closed = True

    def _write(
        self,
        phase: str,
        done: int | None,
        total: int | None,
        label: str | None,
    ) -> bool:
        patch: dict[str, Any] = {
            "progress_phase": phase,
            "progress_updated_at": _utc_now_iso(),
        }
        if done is not None:
            patch["progress_done"] = done
        if total is not None:
            patch["progress_total"] = total
        if label is not None:
            patch["progress_label"] = label
        try:
            (
                self._db.table("scraper_runs")
                .update(patch)
                .eq("id", self._run_id)
                .eq("status", "running")
                .execute()
            )
            return True
        except Exception as exc:  # noqa: BLE001
            if looks_like_missing_column(exc):
                self._disabled = True
                logger.debug(
                    "Scraper progress disabled for run %s: progress columns are missing",
                    self._run_id,
                )
            else:
                logger.debug("Scraper progress write failed: %s: %s", type(exc).__name__, exc)
            return False


def _coerce_count(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


def _coerce_label(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text[:160] if text else ""


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


__all__ = [
    "PHASES",
    "PHASE_DONE",
    "PHASE_SAVING",
    "PHASE_SCANNING",
    "PHASE_STARTING",
    "PLATFORM_DISPLAY_NAMES",
    "PROGRESS_COLUMNS",
    "PROGRESS_DONE_PERCENT",
    "PROGRESS_SAVING_PERCENT",
    "PROGRESS_SCANNING_CEILING",
    "PROGRESS_WRITE_INTERVAL_SEC",
    "ScraperProgress",
    "format_platform_name",
    "format_target_label",
    "looks_like_missing_column",
    "progress_percent",
]
