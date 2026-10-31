"""Audited manual recovery for a permanently retired worker host."""
from __future__ import annotations

import argparse
import re
import socket
from datetime import datetime, timezone

from db.client import get_db
from worker.cleanup import cleanup_job_artifacts
from worker.identity import parse_worker_id
from worker.job_claim import JobClaimManager


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    reclaim = commands.add_parser("force-reclaim-host")
    reclaim.add_argument("--hostname", required=True)
    mode = reclaim.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    reclaim.add_argument("--confirm-host")
    return parser


def _belongs_to_host(row: dict, hostname: str) -> bool:
    parsed = parse_worker_id(str(row.get("worker_id") or ""))
    return bool(parsed and parsed[0] == hostname)


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    if not re.fullmatch(r"[A-Za-z0-9._-]+", args.hostname):
        raise RuntimeError("Hostname contains unsupported characters")
    if args.hostname == socket.gethostname():
        raise RuntimeError("Refusing to force-reclaim the current host")
    if args.apply and args.confirm_host != args.hostname:
        raise RuntimeError("--confirm-host must exactly match --hostname")

    db = get_db()
    all_jobs = db.table("analysis_jobs").select("id,video_id,status,worker_id,attempts").in_("status", ["running", "waiting"]).execute().data or []
    all_scrapers = db.table("scraper_runs").select("id,status,worker_id").in_("status", ["queued", "running"]).execute().data or []
    jobs = [row for row in all_jobs if _belongs_to_host(row, args.hostname)]
    scrapers = [row for row in all_scrapers if _belongs_to_host(row, args.hostname)]

    for row in jobs:
        print(f"analysis_job id={row['id']} status={row['status']} worker_id={row['worker_id']}")
    for row in scrapers:
        print(f"scraper_run id={row['id']} status={row['status']} worker_id={row['worker_id']}")
    print(f"audit host={args.hostname} analysis_jobs={len(jobs)} scraper_runs={len(scrapers)} mode={'apply' if args.apply else 'dry-run'}")
    if args.dry_run:
        return 0

    manager = JobClaimManager()
    jobs_reclaimed = 0
    scrapers_closed = 0
    for row in jobs:
        owned = manager.begin_reclaim(row, db) if row["status"] == "running" else manager.adopt_waiting_reclaim(row, db)
        if owned:
            cleanup_job_artifacts(db, str(owned["id"]), str(owned["video_id"]))
            if manager.finish_reclaim(owned, db):
                jobs_reclaimed += 1
    for row in scrapers:
        result = db.table("scraper_runs").update({
            "status": "error",
            "error_msg": "Force-reclaimed by operator from retired host",
            "finished_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", row["id"]).eq("worker_id", row["worker_id"]).eq("status", row["status"]).execute()
        if result.data:
            scrapers_closed += 1
    print(f"audit_result jobs_reclaimed={jobs_reclaimed} scraper_runs_closed={scrapers_closed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
