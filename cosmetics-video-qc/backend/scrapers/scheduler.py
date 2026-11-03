"""
scrapers/scheduler.py

Background scheduler for automated scraping jobs.
Runs the configured jobs at a fixed daily hour (default: 2 AM).

Install dependency: pip install schedule

Usage (run in background, e.g. as a separate terminal or systemd service):
  python -m scrapers.scheduler

Jobs are configured via SCRAPER_JOBS env var as JSON, or edit DEFAULT_JOBS below.

Example SCRAPER_JOBS:
[
  {"platform": "tiktok",    "source": "hashtag", "query": "skincare",    "n": 20},
  {"platform": "tiktok",    "source": "hashtag", "query": "beautytips",  "n": 20},
  {"platform": "instagram", "source": "account", "query": "cosmetics.lk","n": 30},
  {"platform": "youtube",   "source": "channel", "query": "UCxxxxxx",    "n": 50}
]
"""

import json
import os
import time

from scrapers.config import SCHEDULE_HOUR, is_own_account, own_account_handles
from scrapers.run_scraper import run as run_scraper


DEFAULT_JOBS = [
    {"platform": "tiktok",    "source": "hashtag", "query": "skincare",   "n": 20},
    {"platform": "tiktok",    "source": "hashtag", "query": "glowup",     "n": 20},
    {"platform": "instagram", "source": "hashtag", "query": "skincareroutine", "n": 20},
    {"platform": "youtube",   "source": "search",  "query": "sri lanka skincare review", "n": 20},
]


def get_jobs() -> list[dict]:
    raw = os.getenv("SCRAPER_JOBS")
    if raw:
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            print("  [Scheduler] Invalid SCRAPER_JOBS JSON - using DEFAULT_JOBS")
    return DEFAULT_JOBS


def run_checkpoint_evaluation():
    try:
        from prediction.feedback import evaluate_and_log_checkpoints
        print("[Scheduler] Evaluating pending post-publish prediction checkpoints...")
        logged = evaluate_and_log_checkpoints()
        print(f"[Scheduler] Checkpoint evaluation complete: {len(logged)} checkpoint(s) logged.")
    except Exception as e:
        print(f"[Scheduler] Checkpoint evaluation error: {e}")


def split_own_account_jobs(jobs: list[dict], own=None) -> tuple[list[dict], list[dict]]:
    """P4.4: own-account jobs are never run. Returns (runnable, skipped)."""
    own_handles = own_account_handles() if own is None else own
    runnable: list[dict] = []
    skipped: list[dict] = []
    for job in jobs:
        if job.get("source") in ("account", "channel") and is_own_account(
            job.get("platform"), job.get("query"), own_handles
        ):
            skipped.append(job)
        else:
            runnable.append(job)
    return runnable, skipped


def run_all_jobs():
    jobs = get_jobs()
    runnable, skipped = split_own_account_jobs(jobs)
    if skipped:
        print(
            f"[Scheduler] Skipping {len(skipped)} own-account job(s): "
            "own-account tracking is disabled (no scraper is called for them)."
        )
    print(f"[Scheduler] Running {len(runnable)} scraper jobs...")
    for job in runnable:
        run_scraper(
            platform=job["platform"],
            source=job["source"],
            query=job["query"],
            n=job.get("n", 20),
        )
    print("[Scheduler] All scraper jobs done.")
    run_checkpoint_evaluation()



def main():
    try:
        import schedule
    except ImportError:
        raise ImportError("schedule is required: pip install schedule")

    schedule.every().day.at(f"{SCHEDULE_HOUR:02d}:00").do(run_all_jobs)
    schedule.every().hour.do(run_checkpoint_evaluation)
    print(f"[Scheduler] Scheduled scrapers daily at {SCHEDULE_HOUR:02d}:00 and checkpoints hourly. Waiting...")

    run_all_jobs()

    while True:
        schedule.run_pending()
        time.sleep(60)


if __name__ == "__main__":
    main()
