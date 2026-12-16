from __future__ import annotations

import argparse
import json
import os
import time
from datetime import datetime, timezone
from typing import Any, Callable

from db.client import get_db

KEY = "__system_deploy_paused"
ANALYSIS_ACTIVE_FILTER = "status.eq.running,and(status.eq.waiting,current_stage.eq.reclaim_cleanup)"
# RUN 11 / F-20: "recovering" was listed here but nothing in the backend, the
# frontend or the SQL ever writes it (scraper_runs uses queued / running / success /
# partial / error). tests/test_scraper_active_statuses.py fails if a reader re-adds a
# status that has no producer.
SCRAPER_ACTIVE_STATUSES = ("running",)
# RUN 11 / F-22: a competitor progress check is work the same worker runs inline, and
# the heartbeat already reports active_work.kind = "competitor_check". Before this,
# drain() could declare the system drained while a check was still writing rows.
CHECK_ACTIVE_STATUSES = ("queued", "running")


def is_pause_value(value: Any) -> bool:
    return value is True or (isinstance(value, dict) and value.get("paused") is True)


def set_pause(paused: bool) -> None:
    get_db().table("settings").upsert({
        "key": KEY,
        "value": {"paused": paused},
        "description": "Deployment drain gate",
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }, on_conflict="key").execute()


def is_paused() -> bool:
    result = get_db().table("settings").select("value").eq("key", KEY).maybe_single().execute()
    # maybe_single() returns None when the row is absent: not paused.
    return is_pause_value((getattr(result, "data", None) or {}).get("value"))


def active_work() -> dict[str, list[dict[str, Any]]]:
    db = get_db()
    analyses = (
        db.table("analysis_jobs")
        .select("id,started_at,status,current_stage")
        .or_(ANALYSIS_ACTIVE_FILTER)
        .execute().data
        or []
    )
    scrapers = (
        db.table("scraper_runs")
        .select("id,started_at,status")
        .in_("status", list(SCRAPER_ACTIVE_STATUSES))
        .execute().data
        or []
    )
    checks = (
        db.table("competitor_check_runs")
        .select("id,started_at,status")
        .in_("status", list(CHECK_ACTIVE_STATUSES))
        .execute().data
        or []
    )
    return {"analyses": analyses, "scrapers": scrapers, "checks": checks}


def active_count() -> int:
    work = active_work()
    return len(work["analyses"]) + len(work["scrapers"]) + len(work["checks"])


def drain(
    timeout: float,
    poll_interval: float,
    *,
    pause_reader: Callable[[], bool] = is_paused,
    work_reader: Callable[[], dict[str, list[dict[str, Any]]]] = active_work,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
) -> dict[str, list[dict[str, Any]]]:
    if timeout <= 0 or poll_interval <= 0:
        raise ValueError("timeout and poll interval must be positive")
    if not pause_reader():
        raise RuntimeError("Refusing to drain while deployment pause is not set")

    deadline = monotonic() + timeout
    sleep(poll_interval)  # Let every old worker observe the barrier at least once.
    stable_zero = 0
    last_work: dict[str, list[dict[str, Any]]] = {"analyses": [], "scrapers": [], "checks": []}
    while monotonic() < deadline:
        if not pause_reader():
            raise RuntimeError("Deployment pause disappeared while draining")
        last_work = work_reader()
        # RUN 11 / F-22: a competitor check counts as work. Use .get() so a caller
        # that injects an older two-list reader keeps working.
        if last_work.get("analyses") or last_work.get("scrapers") or last_work.get("checks"):
            stable_zero = 0
        else:
            stable_zero += 1
            if stable_zero >= 2:
                return last_work
        sleep(poll_interval)
    raise TimeoutError(f"Timed out waiting for active work to drain: {json.dumps(last_work, default=str)}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["pause", "resume", "status", "drain"])
    parser.add_argument("--timeout", type=int, default=1800)
    parser.add_argument("--poll-interval", type=float, default=float(os.getenv("WORKER_POLL_INTERVAL_SEC", "3")))
    args = parser.parse_args()
    if args.action == "pause":
        set_pause(True)
    elif args.action == "resume":
        set_pause(False)
    elif args.action == "status":
        print(json.dumps({"paused": is_paused(), "active": active_work()}, default=str, sort_keys=True))
    else:
        drain(args.timeout, args.poll_interval)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
