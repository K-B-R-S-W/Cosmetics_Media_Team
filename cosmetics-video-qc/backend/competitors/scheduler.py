"""
competitors/scheduler.py — Phase 13 Weekly Competitor & Ad Scheduler

Weekly competitor scrape scheduler for social posts and active ad creatives.
Reads its target list from the `competitors` table via ingest_all_active_competitors().
Runs weekly on Sundays at 3 AM by default (COMPETITOR_SCHEDULE_WEEKDAY/HOUR).
"""

import logging
import os
import time

from competitors.weekday import normalize_weekday, weekday_name
from config.env_numbers import env_int

logger = logging.getLogger("competitors.scheduler")

COMPETITOR_SCHEDULE_WEEKDAY = os.getenv("COMPETITOR_SCHEDULE_WEEKDAY", "sunday")
# RUN 15 / F2-11: a blank or garbage value falls back to the documented default
# instead of raising at import (the worker imports this module's siblings).
COMPETITOR_SCHEDULE_HOUR    = env_int("COMPETITOR_SCHEDULE_HOUR", 3, minimum=0)
POSTS_PER_ACCOUNT           = env_int("COMPETITOR_POSTS_PER_ACCOUNT", 30, minimum=1)
COMPETITOR_SCHEDULER_RUN_ON_START = os.getenv(
    "COMPETITOR_SCHEDULER_RUN_ON_START", "1"
).strip().lower() not in ("0", "false", "off", "no")


def run_all():
    from competitors.ingest_competitor import ingest_all_active_competitors
    result = ingest_all_active_competitors(n=POSTS_PER_ACCOUNT, include_ads=True)
    print(
        f"[CompetitorScheduler] {result['posts_added']} posts & {result.get('ads_added', 0)} ads across "
        f"{result['accounts']} accounts ({result['skipped']} skipped, "
        f"{len(result['errors'])} errors)"
    )
    for err in result["errors"]:
        print(f"  [ERROR] {err}")
    if result.get("analysis_error"):
        print(f"  [ERROR] analysis generation failed: {result['analysis_error']}")

    print("[CompetitorScheduler] Done.")


def main():
    try:
        import schedule
    except ImportError:
        raise ImportError("schedule required: pip install schedule")

    weekday = normalize_weekday(COMPETITOR_SCHEDULE_WEEKDAY)
    if weekday is None:
        logger.error(
            "COMPETITOR_SCHEDULE_WEEKDAY=%r is not a weekday (0=Sunday...6=Saturday, "
            "or sun/sunday...sat/saturday); competitor schedule disabled",
            COMPETITOR_SCHEDULE_WEEKDAY,
        )
        return 1
    name = weekday_name(weekday)
    getattr(schedule.every(), name).at(
        f"{COMPETITOR_SCHEDULE_HOUR:02d}:00"
    ).do(run_all)

    print(f"[CompetitorScheduler] Scheduled weekly on {name} at {COMPETITOR_SCHEDULE_HOUR:02d}:00")
    if COMPETITOR_SCHEDULER_RUN_ON_START:
        run_all()  # run immediately on start

    while True:
        schedule.run_pending()
        time.sleep(60)


if __name__ == "__main__":
    main()
