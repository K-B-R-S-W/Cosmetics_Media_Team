"""Enqueue the weekly competitor scan without running it.

The web app is hosted on Vercel, so it cannot spawn a process. This module is the
local/worker-side tick: it reads one settings value, decides whether the weekly
slot is due, and inserts exactly one queued ``scraper_runs`` row. The existing
worker claims that row and does the scraping.

Run with ``python -m competitors.schedule_tick``.
"""
from __future__ import annotations

import logging
import os
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

logger = logging.getLogger("competitors.schedule_tick")

SETTINGS_KEY = "competitor_schedule"
DEFAULT_DAYS = 7

_WEEKDAYS = {
    "monday": 0,
    "tuesday": 1,
    "wednesday": 2,
    "thursday": 3,
    "friday": 4,
    "saturday": 5,
    "sunday": 6,
}


@dataclass(frozen=True)
class Schedule:
    enabled: bool
    weekday: int
    hour: int
    days: int


def _parse_weekday(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 0 <= value <= 6 else None
    if isinstance(value, str):
        text = value.strip().lower()
        if text in _WEEKDAYS:
            return _WEEKDAYS[text]
        if text.isdigit():
            number = int(text)
            return number if 0 <= number <= 6 else None
    return None


def _parse_hour(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    try:
        hour = int(value)
    except (TypeError, ValueError):
        return None
    return hour if 0 <= hour <= 23 else None


def _parse_days(value: object) -> int:
    if isinstance(value, bool):
        return DEFAULT_DAYS
    try:
        days = int(value)
    except (TypeError, ValueError):
        return DEFAULT_DAYS
    return days if days > 0 else DEFAULT_DAYS


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _parse_last_enqueued_at(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return _as_utc(value)
    if isinstance(value, str) and value.strip():
        try:
            return _as_utc(datetime.fromisoformat(value.replace("Z", "+00:00")))
        except ValueError:
            return None
    return None


def _schedule_from_value(value: dict) -> Schedule | None:
    enabled = value.get("enabled", True)
    if not isinstance(enabled, bool):
        return None
    weekday = _parse_weekday(value.get("weekday"))
    hour = _parse_hour(value.get("hour"))
    if not enabled:
        return Schedule(
            enabled=False,
            weekday=weekday if weekday is not None else 0,
            hour=hour if hour is not None else 0,
            days=_parse_days(value.get("days")),
        )
    if weekday is None or hour is None:
        return None
    return Schedule(enabled=True, weekday=weekday, hour=hour, days=_parse_days(value.get("days")))


def _schedule_from_env() -> Schedule | None:
    weekday_raw = os.getenv("COMPETITOR_SCHEDULE_WEEKDAY")
    hour_raw = os.getenv("COMPETITOR_SCHEDULE_HOUR")
    if weekday_raw in (None, "") or hour_raw in (None, ""):
        return None
    weekday = _parse_weekday(weekday_raw)
    hour = _parse_hour(hour_raw)
    if weekday is None or hour is None:
        logger.warning(
            "COMPETITOR_SCHEDULE_WEEKDAY/HOUR are invalid (%r/%r); schedule disabled",
            weekday_raw,
            hour_raw,
        )
        return None
    return Schedule(enabled=True, weekday=weekday, hour=hour, days=DEFAULT_DAYS)


def read_schedule(db) -> tuple[Schedule, dict] | None:
    """Return (schedule, raw settings value), or None when it cannot be used.

    A settings read failure is deliberately fail-closed: no row is inserted. Only a
    missing key falls back to the two existing environment variables.
    """
    try:
        response = (
            db.table("settings")
            .select("value")
            .eq("key", SETTINGS_KEY)
            .maybe_single()
            .execute()
        )
    except Exception as exc:
        logger.warning("Could not read %s; no run enqueued: %s", SETTINGS_KEY, exc)
        return None

    data = getattr(response, "data", None)
    value = data.get("value") if isinstance(data, dict) else data
    if isinstance(value, dict):
        schedule = _schedule_from_value(value)
        if schedule is None:
            logger.warning("%s is invalid; no run enqueued", SETTINGS_KEY)
            return None
        return schedule, value

    if value is not None:
        logger.warning("%s is not an object; falling back to environment", SETTINGS_KEY)
    schedule = _schedule_from_env()
    if schedule is None:
        logger.info(
            "No %s setting and no COMPETITOR_SCHEDULE_WEEKDAY/HOUR env; schedule disabled",
            SETTINGS_KEY,
        )
        return None
    return schedule, {}


def most_recent_slot(now: datetime, weekday: int, hour: int) -> datetime:
    """The latest occurrence of ``weekday`` at ``hour`` at or before ``now``."""
    now = _as_utc(now)
    target = now.replace(hour=hour, minute=0, second=0, microsecond=0)
    candidate = target + timedelta(days=(weekday - now.weekday()) % 7)
    if candidate > now:
        candidate -= timedelta(days=7)
    return candidate


def is_due(schedule: Schedule, last_enqueued_at: datetime | None, now: datetime) -> bool:
    if not schedule.enabled:
        return False
    slot = most_recent_slot(now, schedule.weekday, schedule.hour)
    return last_enqueued_at is None or _as_utc(last_enqueued_at) < slot


def tick(db=None, now: datetime | None = None) -> int:
    """Enqueue at most one run. Returns 1 when a row was inserted."""
    if db is None:
        from db.client import get_db

        db = get_db()
    now = _as_utc(now or datetime.now(timezone.utc))
    loaded = read_schedule(db)
    if loaded is None:
        return 0
    schedule, raw_value = loaded
    if not is_due(schedule, _parse_last_enqueued_at(raw_value.get("last_enqueued_at")), now):
        return 0

    run_id = str(uuid.uuid4())
    now_iso = now.isoformat()
    try:
        db.table("scraper_runs").insert({
            "id": run_id,
            "platform": "all",
            "run_type": "competitor_posts",
            "source": "schedule_tick",
            "posts_added": 0,
            "status": "queued",
            "started_at": now_iso,
            "details": {"days": schedule.days, "trigger": "schedule_tick"},
        }).execute()
    except Exception as exc:
        logger.error("Could not enqueue the scheduled competitor run: %s", exc)
        return 0

    updated = dict(raw_value)
    updated.update({
        "enabled": schedule.enabled,
        "weekday": schedule.weekday,
        "hour": schedule.hour,
        "days": schedule.days,
        "last_enqueued_at": now_iso,
    })
    try:
        db.table("settings").upsert({
            "key": SETTINGS_KEY,
            "value": updated,
            "description": "Weekly competitor scan schedule and last enqueue time",
            "updated_at": now_iso,
        }, on_conflict="key").execute()
    except Exception as exc:
        logger.warning("Run %s enqueued but last_enqueued_at could not be saved: %s", run_id, exc)
    logger.info("Enqueued scheduled competitor run %s (days=%d)", run_id, schedule.days)
    return 1


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] (%(name)s) %(message)s",
    )
    tick()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
