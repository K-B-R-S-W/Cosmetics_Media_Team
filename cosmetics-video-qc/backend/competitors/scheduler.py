"""
competitors/scheduler.py — Phase 13 Weekly Competitor & Ad Scheduler

Weekly competitor scrape scheduler for social posts and active ad creatives.
Reads its target list from the `competitors` table via ingest_all_active_competitors().
Runs weekly on Sundays at 3 AM by default (COMPETITOR_SCHEDULE_WEEKDAY/HOUR).
"""

import os
import time

COMPETITOR_SCHEDULE_WEEKDAY = os.getenv("COMPETITOR_SCHEDULE_WEEKDAY", "sunday")
COMPETITOR_SCHEDULE_HOUR    = int(os.getenv("COMPETITOR_SCHEDULE_HOUR", "3"))
POSTS_PER_ACCOUNT           = int(os.getenv("COMPETITOR_POSTS_PER_ACCOUNT", "30"))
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

    getattr(schedule.every(), COMPETITOR_SCHEDULE_WEEKDAY).at(
        f"{COMPETITOR_SCHEDULE_HOUR:02d}:00"
    ).do(run_all)

    print(f"[CompetitorScheduler] Scheduled weekly on {COMPETITOR_SCHEDULE_WEEKDAY} at {COMPETITOR_SCHEDULE_HOUR:02d}:00")
    if COMPETITOR_SCHEDULER_RUN_ON_START:
        run_all()  # run immediately on start

    while True:
        schedule.run_pending()
        time.sleep(60)


if __name__ == "__main__":
    main()
