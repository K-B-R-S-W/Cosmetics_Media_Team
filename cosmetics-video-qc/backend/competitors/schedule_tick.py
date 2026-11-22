"""Enqueue the daily competitor scan without running it.

The settings row is the only schedule source. There is no environment fallback:
a missing or disabled row means nothing is ever enqueued. The weekday is evaluated
in Sri Lanka time (fixed UTC+05:30); the time of day is fixed by the external cron
entry, so this module has no hour setting.

Run with ``python -m competitors.schedule_tick``.
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from competitors.weekday import normalize_weekday
from competitors.run_scope import details_with_scope, scope_key

logger = logging.getLogger("competitors.schedule_tick")

SETTINGS_KEY = "competitor_schedule"
DEFAULT_DAYS = 7
SRI_LANKA_OFFSET = timedelta(hours=5, minutes=30)
ORGANIC_RUN_TYPE = "competitor_posts"
ADS_RUN_TYPE = "competitor_ads"
PROFILES_RUN_TYPE = "competitor_profiles"


@dataclass(frozen=True)
class Schedule:
    enabled: bool
    weekday: int
    scan_organic: bool
    scan_ads: bool
    days: int
    scan_profiles: bool = False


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


def _bool_or_default(value: object, default: bool) -> bool:
    return value if isinstance(value, bool) else default


def _schedule_from_value(value: dict) -> Schedule | None:
    if not isinstance(value, dict):
        return None
    enabled = value.get("enabled", False)
    if not isinstance(enabled, bool):
        return None
    weekday = normalize_weekday(value.get("weekday"))
    if weekday is None:
        if enabled:
            return None
        weekday = 0
    return Schedule(
        enabled=enabled,
        weekday=weekday,
        scan_organic=_bool_or_default(value.get("scan_organic"), True),
        scan_ads=_bool_or_default(value.get("scan_ads"), False),
        scan_profiles=_bool_or_default(value.get("scan_profiles"), False),
        days=_parse_days(value.get("days")),
    )


def read_schedule(db) -> tuple[Schedule, dict] | None:
    """Return (schedule, raw settings value), or None when it cannot be used.

    Missing, malformed and read-failure states are all fail-closed. The two old
    COMPETITOR_SCHEDULE_* environment variables are deliberately ignored.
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
    if not isinstance(value, dict):
        logger.info("No %s setting; schedule disabled", SETTINGS_KEY)
        return None
    schedule = _schedule_from_value(value)
    if schedule is None:
        logger.warning("%s is invalid; schedule disabled", SETTINGS_KEY)
        return None
    return schedule, value


def sri_lanka_day(now: datetime) -> tuple[str, int]:
    """Return (YYYY-MM-DD, cron weekday 0=Sunday) in Sri Lanka time."""
    local = _as_utc(now) + SRI_LANKA_OFFSET
    return local.date().isoformat(), (local.weekday() + 1) % 7


def _last_date_key(value: object) -> str | None:
    parsed = _parse_last_enqueued_at(value)
    if parsed is None:
        return None
    local = parsed + SRI_LANKA_OFFSET
    return local.date().isoformat()


def _slot_is_due(last_value: object, today_key: str) -> bool:
    last_key = _last_date_key(last_value)
    return last_key is None or last_key < today_key


def decision_for(schedule: Schedule, raw_value: dict, now: datetime) -> dict | None:
    """The one run this daily check should enqueue, or None."""
    if not schedule.enabled:
        return None
    today_key, today_weekday = sri_lanka_day(now)
    if today_weekday != schedule.weekday:
        return None

    organic_due = schedule.scan_organic and _slot_is_due(raw_value.get("last_enqueued_at"), today_key)
    ads_due = schedule.scan_ads and _slot_is_due(raw_value.get("last_ads_enqueued_at"), today_key)
    if not organic_due and not ads_due:
        return None

    if ads_due:
        return {
            "run_type": ADS_RUN_TYPE,
            "include_posts": bool(organic_due),
            "mark_organic": bool(organic_due),
            "mark_ads": True,
            "mark_profiles": False,
            "days": schedule.days,
        }
    return {
        "run_type": ORGANIC_RUN_TYPE,
        "include_posts": True,
        "mark_organic": True,
        "mark_ads": False,
        "mark_profiles": False,
        "days": schedule.days,
    }


def is_due(schedule: Schedule, raw_value: dict, now: datetime) -> bool:
    return decision_for(schedule, raw_value, now) is not None


def profile_decision_for(schedule: Schedule, raw_value: dict, now: datetime) -> dict | None:
    """The profiles-only run this daily check should enqueue, or None.

    It is independent of the organic/ads decision, so one tick may enqueue both.
    """
    if not schedule.enabled or not schedule.scan_profiles:
        return None
    today_key, today_weekday = sri_lanka_day(now)
    if today_weekday != schedule.weekday:
        return None
    if not _slot_is_due(raw_value.get("last_profiles_enqueued_at"), today_key):
        return None
    return {
        "run_type": PROFILES_RUN_TYPE,
        "include_posts": False,
        "mark_organic": False,
        "mark_ads": False,
        "mark_profiles": True,
        "days": schedule.days,
    }


def _active_run_exists(db, run_types: set[str]) -> bool:
    """True when the same work is already queued or running (W5, scope-aware).

    Prefers the scope key when the row carries one; a row without a key (created
    before migration 028 or by an older build) falls back to the run_type match, so
    the guard keeps working during the transition.
    """
    try:
        rows = (
            db.table("scraper_runs")
            .select("id,run_type,status,platform,scope_key")
            .in_("status", ["queued", "running"])
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("Could not check active scraper runs; no run enqueued: %s", exc)
        return True
    for row in rows:
        row_key = str(row.get("scope_key") or "")
        if row_key:
            wanted = {
                scope_key(run_type, row.get("platform") or "all", "all")
                for run_type in run_types
            }
            if row_key in wanted:
                return True
        elif str(row.get("run_type") or "") in run_types:
            return True
    return False


def _enqueue_decision(db, decision: dict, now_iso: str) -> str | None:
    run_id = str(uuid.uuid4())
    key = scope_key(decision["run_type"], "all", "all", decision.get("days"))
    try:
        db.table("scraper_runs").insert({
            "id": run_id,
            "platform": "all",
            "run_type": decision["run_type"],
            "source": "schedule_tick",
            "posts_added": 0,
            "status": "queued",
            "started_at": now_iso,
            "scope_key": key,
            "details": details_with_scope({
                "days": decision["days"],
                "trigger": "schedule_tick",
                "include_posts": decision["include_posts"],
            }, key),
        }).execute()
    except Exception as exc:
        # W5: migration 028 adds a partial unique index on the active scope key, so
        # a concurrent enqueue of the same work now fails here instead of creating a
        # duplicate. That is the intended outcome, not an error.
        if "duplicate key" in str(exc).lower() or "23505" in str(exc):
            logger.info(
                "Skipped scheduled %s run: another path claimed scope %s first",
                decision["run_type"], key,
            )
            return None
        logger.error("Could not enqueue the scheduled competitor run: %s", exc)
        return None
    return run_id


def tick(db=None, now: datetime | None = None) -> int:
    """Enqueue the due organic/ads and profiles runs. Returns the number inserted."""
    if db is None:
        from db.client import get_db

        db = get_db()
    now = _as_utc(now or datetime.now(timezone.utc))
    loaded = read_schedule(db)
    if loaded is None:
        return 0
    schedule, raw_value = loaded
    decisions = [
        decision_for(schedule, raw_value, now),
        profile_decision_for(schedule, raw_value, now),
    ]
    now_iso = now.isoformat()
    inserted: list[dict] = []
    for decision in decisions:
        if decision is None:
            continue
        run_types = {decision["run_type"]}
        if decision["include_posts"]:
            run_types.add(ORGANIC_RUN_TYPE)
        if _active_run_exists(db, run_types):
            logger.info(
                "Skipped scheduled %s run: the same work is already queued/running",
                decision["run_type"],
            )
            continue
        run_id = _enqueue_decision(db, decision, now_iso)
        if run_id:
            inserted.append(decision)
            logger.info(
                "Enqueued scheduled competitor run %s (type=%s, days=%d)",
                run_id,
                decision["run_type"],
                decision["days"],
            )

    if not inserted:
        return 0

    updated = dict(raw_value)
    updated.update({
        "enabled": schedule.enabled,
        "weekday": schedule.weekday,
        "scan_organic": schedule.scan_organic,
        "scan_ads": schedule.scan_ads,
        "scan_profiles": schedule.scan_profiles,
        "days": schedule.days,
    })
    for decision in inserted:
        if decision["mark_organic"]:
            updated["last_enqueued_at"] = now_iso
        if decision["mark_ads"]:
            updated["last_ads_enqueued_at"] = now_iso
        if decision["mark_profiles"]:
            updated["last_profiles_enqueued_at"] = now_iso
    try:
        db.table("settings").upsert({
            "key": SETTINGS_KEY,
            "value": updated,
            "description": "Daily competitor scan schedule and last enqueue times",
            "updated_at": now_iso,
        }, on_conflict="key").execute()
    except Exception as exc:
        logger.warning("Runs were enqueued but the last enqueue times could not be saved: %s", exc)
    return len(inserted)


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] (%(name)s) %(message)s",
    )
    tick()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
